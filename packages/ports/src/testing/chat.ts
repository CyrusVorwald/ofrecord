import { describe, expect, it } from "vitest";
import type { ChatCard, ChatPort, ChatRequest, ChatUser } from "../chat.ts";
import { isPortError, type PortErrorCode } from "../errors.ts";

/**
 * How a test's token or signature goes wrong, each a request the adapter must refuse. A fixture
 * names those its platform can be forged by: a shared signing secret (Slack) has no audience,
 * issuer, endpoint, or channel key.
 */
export type Forgery =
  | "unsigned"
  | "other-key"
  | "other-audience"
  | "other-issuer"
  /** A token past its life, or a signature over a timestamp outside the platform's window: a replay. */
  | "expired"
  | "other-endpoint"
  /** Signed by a key the platform publishes but endorses only for another channel, such as Web Chat. */
  | "other-channel-key";

/** The refusals of a post or a rewrite the port documents, which the service branches on. */
type ChatSendRefusal = "gone" | "access_revoked" | "rate_limited" | "provider_error";

/**
 * What the send half of the chat contract runs against: a post and a rewrite, what the platform
 * received, and its refusals. A stand-in that records cards rather than meeting a platform, such as
 * the service tests' recording chat, runs this half alone (`chatSendContract`).
 */
export type ChatSendFixture = Pick<
  ChatFixture,
  "port" | "problems" | "decisionButtons" | "sent" | "refuse"
>;

/**
 * What the chat contract runs against: the adapter, pointed at a stand-in for the platform that
 * signs what it is asked to, records what the adapter sends it, and answers the platform's own
 * refusals when told to; the platform's requests as it sends them, recorded; and the platform's own
 * reading of a card payload.
 */
export interface ChatFixture {
  port: ChatPort;
  /** The request the platform would send with `body`, its token or signature in its headers, or a forged one. */
  sign(body: string, forgery?: Forgery): Promise<ChatRequest>;
  /** The forgeries the platform's scheme can suffer, each of which must be refused. */
  forgeries: Forgery[];
  /**
   * Recorded requests: a press of `decide` with `data`, a refresh where the platform asks for one,
   * an install where it says so, something else, and the press changed to another body, which the
   * press's signature must not carry; and, where a platform has them, a press as another channel of
   * the same bot sends it (Web Chat, whose client writes its own person and tenant), signed as the
   * platform signs it, which the adapter must refuse all the same.
   */
  requests: {
    press: string;
    refresh?: string;
    installed?: string;
    other: string;
    elsewhere: string;
    otherChannel?: string;
    /**
     * Where the platform previews links (wave 7, CMP-7): the request that says `url` was pasted,
     * signed by `sign` as the platform signs it, and where its answer is drawn: the HTTP answer's
     * body, or what the stand-in recorded of the reply.
     */
    link?: { body: string; url: string };
  };
  /** The data the press's button carried. */
  pressData: Record<string, unknown>;
  /** What is wrong with a card payload by the platform's schema; empty when it accepts it. */
  problems(payload: unknown): string[];
  /** The labels of the buttons in a payload that record a decision. */
  decisionButtons(payload: unknown): string[];
  /** The card payloads the stand-in received, in order, posts and rewrites alike. */
  sent(): Promise<unknown[]>;
  /**
   * Each makes the stand-in answer the adapter's next post or rewrite of a message with the
   * platform's own refusal of that kind (ADR 0006, section 7). `rate_limited` names a wait and
   * still slows the adapter after any wait it waits out in place, so the refusal carries the wait.
   * Every platform has `gone`, `rate_limited`, and `provider_error`; a
   * platform whose access is a workspace's token also has `access_revoked`.
   */
  refuse: Record<"gone" | "rate_limited" | "provider_error", () => void | Promise<void>> &
    Partial<Record<"access_revoked", () => void | Promise<void>>>;
  /**
   * For a port with `tab`: a single sign-on token the platform issued for this app to `person`, and
   * tokens it must refuse (another tenant's, another app's, one signed by no key it publishes).
   */
  tab?: { person: ChatUser; token(): Promise<string>; forged(): Promise<string[]> };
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

/** Every request the platform sends, read by a port that must refuse it. */
const refused = (e: unknown) => isPortError(e, "invalid_token");

/**
 * Behaviour every chat adapter must show (ADR 0014, Consequences: signed fixtures in, typed
 * interactions out; a card in, a payload the platform's schema accepts). `make` returns a fresh
 * fixture for each case. A notify-only adapter (`inbound: false`, Teams' tab in a boundary) shows
 * instead that it refuses every request, however signed, and never draws a decision button.
 */
export function chatContract(
  name: string,
  make: () => ChatFixture | Promise<ChatFixture>,
  options: { inbound?: boolean; tab?: boolean } = {},
) {
  describe(`${name} chat contract`, () => {
    it("has a tab only when it is run with one", async () => {
      expect((await make()).port.tab !== undefined).toBe(options.tab === true);
    });
    if (options.inbound === false) notifyOnly(make);
    else interactive(make);
    sends(make, options.inbound !== false);
    if (options.tab) tabSignIn(make);
  });
}

function tabSignIn(make: () => ChatFixture | Promise<ChatFixture>) {
  it("signs a person in to its tab by the platform's token for this app, and refuses every other with invalid_token", async () => {
    const f = await make();
    if (!(f.port.tab && f.tab)) throw new Error("A tab's fixture gives its tokens.");
    expect(await f.port.tab.signIn(await f.tab.token())).toEqual(f.tab.person);
    const forged = await f.tab.forged();
    expect(forged.length).toBeGreaterThan(0);
    for (const token of [...forged, "not-a-token"])
      await expect(f.port.tab.signIn(token)).rejects.toSatisfy(refused);
  });
}

function notifyOnly(make: () => ChatFixture | Promise<ChatFixture>) {
  it("takes nothing inbound: every request is refused, signed or not", async () => {
    const f = await make();
    expect(f.port.inbound).toBe(false);
    for (const body of [f.requests.press, f.requests.other]) {
      await expect(f.port.receive(await f.sign(body))).rejects.toSatisfy(refused);
      await expect(f.port.receive({ headers: {}, body })).rejects.toSatisfy(refused);
    }
  });

  it("draws no decision button, even for a card that offers one", async () => {
    const f = await make();
    const answered = f.port.answer(card([approve, open]));
    expect(f.decisionButtons(answered.body)).toEqual([]);
  });
}

function interactive(make: () => ChatFixture | Promise<ChatFixture>) {
  it("reads a signed press as an action with its verb, its data, the person, and the conversation", async () => {
    const f = await make();
    expect(f.port.inbound).toBe(true);
    const got = await f.port.receive(await f.sign(f.requests.press));
    if (got.kind !== "action") throw new Error(`read as ${got.kind}`);
    expect(got.verb).toBe("decide");
    expect(got.data).toEqual(f.pressData);
    expect(got.interactionId).not.toBe("");
    expect(got.user.tenantId).not.toBe("");
    expect(got.user.userId).not.toBe("");
    expect(got.conversation.serviceUrl).toMatch(/^https?:\/\//);
    expect(got.conversation.conversationId).not.toBe("");
  });

  it("reads a refresh and an install where the platform sends them, and anything else as ignored", async () => {
    const f = await make();
    const read = async (body: string) => f.port.receive(await f.sign(body));
    if (f.requests.refresh)
      expect(await read(f.requests.refresh)).toMatchObject({ kind: "action", verb: "refresh" });
    if (f.requests.installed)
      expect(await read(f.requests.installed)).toMatchObject({ kind: "installed" });
    expect(await read(f.requests.other)).toEqual({ kind: "ignored" });
  });

  it("reads a pasted link where the platform previews them, and answers a preview, or an offer to connect, in the platform's schema", async () => {
    const f = await make();
    if (!f.requests.link) return;
    expect(f.port.unfurl).toBeDefined();
    const read = await f.port.receive(await f.sign(f.requests.link.body));
    if (read.kind !== "link") throw new Error(`read as ${read.kind}`);
    expect(read.urls).toEqual([f.requests.link.url]);
    expect(read.user.tenantId).not.toBe("");
    expect(read.user.userId).not.toBe("");
    const preview = card([open], { title: "Case 12" });
    const shown = await delivered(
      f,
      f.port.unfurl?.(
        read,
        { previews: [{ url: f.requests.link.url, card: preview }] },
        {
          token: "token-1",
        },
      ) as ReturnType<ChatPort["answer"]>,
    );
    expect(JSON.stringify(shown)).toContain("Case 12");
    expect(f.decisionButtons(shown)).toEqual([]);
    const offer = await delivered(
      f,
      f.port.unfurl?.(
        read,
        { connect: { url: "https://ofrecord.test/chat/connect/t", text: "Connect your account." } },
        { token: "token-1" },
      ) as ReturnType<ChatPort["answer"]>,
    );
    expect(JSON.stringify(offer)).toContain("https://ofrecord.test/chat/connect/t");
  });

  it("refuses with invalid_token every request whose token or signature is missing, forged, replayed, or for another app, issuer, endpoint, or channel", async () => {
    const f = await make();
    expect(f.forgeries).toContain("unsigned");
    expect(f.forgeries).toContain("other-key");
    expect(f.forgeries).toContain("expired");
    for (const forgery of f.forgeries) {
      const sent = f.port.receive(await f.sign(f.requests.press, forgery));
      await expect(sent, forgery).rejects.toSatisfy(refused);
    }
    // A signature over one body does not carry another.
    const signed = await f.sign(f.requests.press);
    const moved = f.port.receive({ ...signed, body: f.requests.elsewhere });
    await expect(moved).rejects.toSatisfy(refused);
    // Another channel's activity, signed by a key endorsed for it, names a person it cannot vouch for.
    if (f.requests.otherChannel) {
      const forged = f.port.receive(await f.sign(f.requests.otherChannel));
      await expect(forged).rejects.toSatisfy(refused);
    }
  });

  it("answers a press with the card as the platform's schema takes it, each decision with its confirmation sentence", async () => {
    const f = await make();
    const pressed = await f.port.receive(await f.sign(f.requests.press));
    if (pressed.kind !== "action") throw new Error(`read as ${pressed.kind}`);
    const answered = f.port.answer(
      card([approve, open], { refresh: { o: "org", c: "card" } }),
      pressed,
    );
    expect(answered.status).toBe(200);
    const drawn = await delivered(f, answered);
    expect(f.problems(drawn)).toEqual([]);
    expect(f.decisionButtons(drawn)).toEqual(["Approve"]);
    const said = JSON.stringify(drawn);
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
    const pressed = await f.port.receive(await f.sign(f.requests.press));
    if (pressed.kind !== "action") throw new Error(`read as ${pressed.kind}`);
    const recording = card([], { status: { text: "Recording your decision…", tone: "default" } });
    const drawn = await delivered(f, f.port.answer(recording, pressed));
    expect(f.problems(drawn)).toEqual([]);
    expect(f.decisionButtons(drawn)).toEqual([]);
    expect(JSON.stringify(drawn)).toContain("Recording your decision…");
  });
}

/**
 * The card an answer showed: sent through its reply where the platform takes it out of band, which
 * the stand-in recorded last, else the HTTP answer's body.
 */
async function delivered(
  f: ChatFixture,
  answered: ReturnType<ChatPort["answer"]>,
): Promise<unknown> {
  if (!answered.reply) return answered.body;
  const said: string[] = [];
  await answered.reply((m) => said.push(m));
  expect(said).toEqual([]);
  return (await f.sent()).at(-1);
}

/** The send half alone: posts, rewrites, and the refusals the service branches on. */
export function chatSendContract(
  name: string,
  make: () => ChatSendFixture | Promise<ChatSendFixture>,
  options: { inbound?: boolean } = {},
) {
  describe(`${name} chat send contract`, () => sends(make, options.inbound !== false));
}

function sends(make: () => ChatSendFixture | Promise<ChatSendFixture>, inbound: boolean) {
  it("posts a card to a person, opening their conversation, then rewrites that message", async () => {
    const f = await make();
    const user = { tenantId: "tenant-1", userId: "object-1" };
    const access = { token: "token-1" };
    // The stand-in may hold what earlier cases sent; this case reads what it sends itself.
    const earlier = (await f.sent()).length;
    const posted = await f.port.post({ user, access }, card([approve, open]));
    expect(posted.messageId).not.toBe("");
    expect(posted.conversationId).not.toBe("");
    await f.port.update(
      posted,
      card([open], { status: { text: "You chose Approve on 11 October 2026.", tone: "good" } }),
      access,
    );
    const sent = (await f.sent()).slice(earlier);
    const first = sent[0];
    expect(f.problems(first)).toEqual([]);
    expect(f.decisionButtons(first)).toEqual(inbound ? ["Approve"] : []);
    expect(JSON.stringify(first)).toContain("Laptop for Rowan");
    if (inbound) {
      // A rewrite replaces the copy; a notify-only platform's entry stands as sent.
      expect(f.decisionButtons(sent[1])).toEqual([]);
      expect(JSON.stringify(sent[1])).toContain("You chose Approve on 11 October 2026.");
    }
    // A known conversation is used as it is.
    const before = (await f.sent()).length;
    await f.port.post({ user, conversation: posted, access }, card([open]));
    expect(await f.sent()).toHaveLength(before + 1);
  });

  it("refuses a post, and a rewrite where it rewrites, as the platform's refusal says: gone, access revoked, slowed down with the wait it named, or failed", async () => {
    const f = await make();
    const user = { tenantId: "tenant-1", userId: "object-1" };
    const access = { token: "token-1" };
    const posted = await f.port.post({ user, access }, card([open]));
    const errorOf = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: unknown) => e,
      );
    const codes = Object.keys(f.refuse) as ChatSendRefusal[];
    for (const code of ["gone", "rate_limited", "provider_error"] as const)
      expect(codes).toContain(code);
    for (const code of codes) {
      const sends: (() => Promise<unknown>)[] = [
        () => f.port.post({ user, conversation: posted, access }, card([open])),
      ];
      if (inbound) sends.push(() => f.port.update(posted, card([open]), access));
      for (const send of sends) {
        await f.refuse[code]?.();
        const error = await errorOf(send());
        expect(isPortError(error) && (error.code as PortErrorCode), code).toBe(code);
        if (code === "rate_limited")
          expect((error as { retryAfterMs?: unknown }).retryAfterMs).toBeGreaterThan(0);
      }
    }
  });
}
