import { describe, expect, it } from "vitest";
import type { ChatCard, ChatPort } from "../chat.ts";
import { isPortError } from "../errors.ts";

/** How a test's token goes wrong, each a request the adapter must refuse. */
export type Forgery =
  | "unsigned"
  | "other-key"
  | "other-audience"
  | "other-issuer"
  | "expired"
  | "other-endpoint"
  /** Signed by a key the platform publishes but endorses only for another channel, such as Web Chat. */
  | "other-channel-key";

/**
 * What the chat contract runs against: the adapter, pointed at a stand-in for the platform that
 * signs what it is asked to and records what the adapter sends it; the platform's requests as it
 * sends them, recorded; and the platform's own reading of a card payload.
 */
export interface ChatFixture {
  port: ChatPort;
  /** The `authorization` header the platform would send with `body`, or a forged one. */
  sign(body: string, forgery?: Forgery): Promise<string | undefined>;
  /**
   * Recorded requests: a press of `decide` with `data`, a refresh, an install, a message, and the
   * press changed to name another endpoint, which the press's token must not carry; and a press as
   * another channel of the same bot sends it (Web Chat, whose client writes its own person and
   * tenant), signed as the platform signs it, which the adapter must refuse all the same.
   */
  requests: {
    press: string;
    refresh: string;
    installed: string;
    other: string;
    elsewhere: string;
    otherChannel: string;
  };
  /** The data the press's button carried. */
  pressData: Record<string, unknown>;
  /** What is wrong with a card payload by the platform's schema; empty when it accepts it. */
  problems(payload: unknown): string[];
  /** The labels of the buttons in a payload that record a decision. */
  decisionButtons(payload: unknown): string[];
  /** The card payloads the stand-in received, in order, posts and rewrites alike. */
  sent(): Promise<unknown[]>;
}

const card = (actions: ChatCard["actions"], extra: Partial<ChatCard> = {}): ChatCard => ({
  summary: "Approval is waiting on you. Laptop for Rowan.",
  eyebrow: "Kettle Basin",
  title: "Laptop for Rowan",
  subtitle: "Purchase request, Case 12. Started by Riley Requester on 1 October 2026.",
  blocks: [
    { kind: "heading", text: "Approval" },
    { kind: "text", text: "It waits on you." },
    { kind: "facts", items: [{ label: "Amount", value: "$1,200" }] },
    {
      kind: "links",
      title: "Evidence",
      items: [{ label: "Quote", url: "https://ofrecord.test/q", detail: "PDF, 40 KB" }],
    },
  ],
  actions,
  ...extra,
});

const open = { kind: "open" as const, label: "Open in OfRecord", url: "https://ofrecord.test/c" };
const approve = {
  kind: "decide" as const,
  label: "Approve",
  confirmation: "Approve ends Case 12 as approved.",
  data: { o: "org", c: "card", outcome: "Approve" },
};

/**
 * Behaviour every chat adapter must show (ADR 0014, Consequences: signed fixtures in, typed
 * interactions out; a card in, a payload the platform's schema accepts). `make` returns a fresh
 * fixture for each case.
 */
export function chatContract(name: string, make: () => ChatFixture | Promise<ChatFixture>) {
  describe(`${name} chat contract`, () => {
    it("reads a signed press as an action with its verb, its data, the person, and the conversation", async () => {
      const f = await make();
      const got = await f.port.receive({
        authorization: await f.sign(f.requests.press),
        body: f.requests.press,
      });
      if (got.kind !== "action") throw new Error(`read as ${got.kind}`);
      expect(got.verb).toBe("decide");
      expect(got.data).toEqual(f.pressData);
      expect(got.interactionId).not.toBe("");
      expect(got.user.tenantId).not.toBe("");
      expect(got.user.userId).not.toBe("");
      expect(got.conversation.serviceUrl).toMatch(/^https?:\/\//);
      expect(got.conversation.conversationId).not.toBe("");
    });

    it("reads a refresh, an install, and anything else", async () => {
      const f = await make();
      const read = async (body: string) =>
        f.port.receive({ authorization: await f.sign(body), body });
      expect(await read(f.requests.refresh)).toMatchObject({ kind: "action", verb: "refresh" });
      expect(await read(f.requests.installed)).toMatchObject({ kind: "installed" });
      expect(await read(f.requests.other)).toEqual({ kind: "ignored" });
    });

    it("refuses with invalid_token every request whose token is missing, forged, expired, for another app, issuer, endpoint, or channel", async () => {
      const f = await make();
      const forgeries: Forgery[] = [
        "unsigned",
        "other-key",
        "other-audience",
        "other-issuer",
        "expired",
        "other-endpoint",
        "other-channel-key",
      ];
      for (const forgery of forgeries) {
        const sent = f.port.receive({
          authorization: await f.sign(f.requests.press, forgery),
          body: f.requests.press,
        });
        await expect(sent, forgery).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
      }
      // A token for one body does not carry another.
      const moved = f.port.receive({
        authorization: await f.sign(f.requests.press),
        body: f.requests.elsewhere,
      });
      await expect(moved).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
      // Another channel's activity, signed by a key endorsed for it, names a person it cannot vouch for.
      const forged = f.port.receive({
        authorization: await f.sign(f.requests.otherChannel),
        body: f.requests.otherChannel,
      });
      await expect(forged).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
    });

    it("answers a press with the card as the platform's schema takes it, each decision with its confirmation sentence", async () => {
      const f = await make();
      const answered = f.port.answer(card([approve, open], { refresh: { o: "org", c: "card" } }));
      expect(answered.status).toBe(200);
      expect(f.problems(answered.body)).toEqual([]);
      expect(f.decisionButtons(answered.body)).toEqual(["Approve"]);
      const said = JSON.stringify(answered.body);
      for (const words of [
        "Approve ends Case 12 as approved.",
        "Laptop for Rowan",
        "Quote",
        "Approval is waiting on you.",
      ])
        expect(said).toContain(words);
    });

    it("draws a copy being recorded with no button at all", async () => {
      const f = await make();
      const recording = card([], { status: { text: "Recording your decision…", tone: "default" } });
      const answered = f.port.answer(recording);
      expect(f.problems(answered.body)).toEqual([]);
      expect(f.decisionButtons(answered.body)).toEqual([]);
      expect(JSON.stringify(answered.body)).toContain("Recording your decision…");
    });

    it("posts a card to a person, opening their conversation, then rewrites that message", async () => {
      const f = await make();
      const user = { tenantId: "tenant-1", userId: "object-1" };
      const posted = await f.port.post({ user }, card([approve, open]));
      expect(posted.messageId).not.toBe("");
      expect(posted.conversationId).not.toBe("");
      await f.port.update(
        posted,
        card([open], { status: { text: "You chose Approve on 11 October 2026.", tone: "good" } }),
      );
      const [first, second] = await f.sent();
      expect(f.problems(first)).toEqual([]);
      expect(f.decisionButtons(first)).toEqual(["Approve"]);
      expect(f.decisionButtons(second)).toEqual([]);
      expect(JSON.stringify(second)).toContain("You chose Approve on 11 October 2026.");
      // A known conversation is used as it is.
      await f.port.post({ user, conversation: posted }, card([open]));
      expect(await f.sent()).toHaveLength(3);
    });
  });
}
