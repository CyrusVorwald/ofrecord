import { uuidv7 } from "@ofrecord/db/ids";
import type { ChatCard, ChatInbound, ChatOAuth, ChatUser } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { recordingChat } from "../testing/recording-chat.ts";
import { caseRefsOf } from "./unfurl.ts";

/**
 * A pasted case link's preview (wave 7, CMP-7): shown only for this deployment's own case page,
 * only to an account connected to a Member of the case's Organization who can read the case, and
 * saying only its Process and number, its stage, and whom it waits on, never "you", its title, or
 * its facts; an account not connected is offered Connect. A Slack workspace's token answers it.
 */
const TEAM = "T0UNFURL01";
const BOT_TOKEN = "xoxb-unfurl-1";

/** Slack's OAuth as a stand-in: an install adds TEAM; a sign-in's code names `team:user`. */
const oauth: ChatOAuth = {
  authorizeUrl: (kind, { state }) => `https://slack.example.test/${kind}?state=${state}`,
  install: async () => ({
    tenantId: TEAM,
    teamId: TEAM,
    name: "Unfurl Basin",
    scopes: ["chat:write", "im:write", "links:read", "links:write"],
    token: BOT_TOKEN,
  }),
  signIn: async ({ code }) => {
    const [tenantId = "", userId = ""] = code.split(":");
    return { tenantId, userId };
  },
  revoke: async () => {},
};

describe("previews of a pasted case link", () => {
  it("finds this deployment's case pages among the addresses pasted, each once", () => {
    const id = "0199d0a1-0000-7000-8000-0000000000c1";
    const at = "https://ofrecord.example";
    expect(
      caseRefsOf(
        [
          `${at}/projects/purchasing/cases/${id}?requirement=approval`,
          `${at}/projects/purchasing/cases/${id}?requirement=approval`,
          `${at}/projects/purchasing/cases/${id}/meetings`,
          `${at}/projects/purchasing/cases`,
          `${at}/projects/purchasing/cases/not-an-id`,
          `https://elsewhere.example/projects/purchasing/cases/${id}`,
          "not an address",
        ],
        `${at}/`,
      ),
    ).toEqual([
      {
        url: `${at}/projects/purchasing/cases/${id}?requirement=approval`,
        slug: "purchasing",
        caseId: id,
      },
      { url: `${at}/projects/purchasing/cases/${id}/meetings`, slug: "purchasing", caseId: id },
    ]);
  });
});

describe.skipIf(!hasDatabase())("previews of a pasted case link, against the record", () => {
  let h: Harness;
  const slack = recordingChat("slack", oauth);
  const teams = recordingChat("teams");
  let atApproval: { id: string; number: number };
  let adminsOwn: { id: string; number: number };

  const pageOf = (caseId: string) => `${h.publicUrl}/projects/purchasing/cases/${caseId}`;
  const link = (user: ChatUser, ...urls: string[]): Extract<ChatInbound, { kind: "link" }> => ({
    kind: "link",
    urls,
    user,
    at: { channel: "C0GENERAL1", ts: "1791780000.000200" },
    later: true,
  });
  const slackUser = (userId: string): ChatUser => ({ tenantId: TEAM, userId });
  const state = async (person: Person, kind: "install" | "sign-in") =>
    new URL(await h.service.chat.slackAuthorizeUrl(h.caller(person), kind)).searchParams.get(
      "state",
    ) ?? "";
  const connectSlack = async (person: Person, userId: string) =>
    h.service.chat.slackSignedIn(h.caller(person), {
      code: `${TEAM}:${userId}`,
      state: await state(person, "sign-in"),
    });
  const textOf = (card: ChatCard | undefined) => JSON.stringify(card);

  beforeAll(async () => {
    h = await createHarness({ chat: { slack, teams } });
    await h.installPurchaseRequest();
    await h.run("add-chat-workspace", "admin", {
      platform: "slack",
      code: "c",
      state: await state("admin", "install"),
    });
    await connectSlack("approver", "U0APPROVER");
    await connectSlack("requester", "U0REQUESTR");
    atApproval = (await h.purchaseToApproval({ vendor: "Pinecrest Furniture" })).case;
    adminsOwn = (await h.startPurchase({ amount: "100", by: "admin" })).case;
  });
  afterAll(async () => {
    await h?.close();
  });

  const posted = { conversationId: "C0GENERAL1", messageId: "1791780000.000200" };
  const previewsOf = (answer: unknown) =>
    (answer as { previews?: { url: string; card: ChatCard }[] } | undefined)?.previews ?? [];
  const offerOf = (answer: unknown) => (answer as { offer?: ChatCard } | undefined)?.offer;

  it("previews only the case's process and number by default, said to anyone in the channel (review B1)", async () => {
    // A reader posts the link where a non-reader may be: the channel sees the minimal preview.
    const said = await h.service.chat.unfurl("slack", {
      ...link(slackUser("U0APPROVER"), pageOf(atApproval.id)),
      posted,
    });
    expect(said?.access).toEqual({ token: BOT_TOKEN });
    const [preview] = previewsOf(said?.answer);
    expect(preview?.card).toEqual({
      summary: `Purchase request, Case ${atApproval.number}.`,
      eyebrow: "Purchase request",
      title: `Case ${atApproval.number}`,
      blocks: [],
      actions: [{ kind: "open", label: "Open in OfRecord", url: pageOf(atApproval.id) }],
    });
    // No stage, no one waited on, no title: what a channel member who cannot read the case sees.
    expect(textOf(preview?.card)).not.toMatch(/Waiting on|Decision|Pinecrest/);
    // Its poster alone is asked whether to show more, with Show and Not now.
    const offer = offerOf(said?.answer);
    expect(offer?.summary).toBe(
      `Show where Case ${atApproval.number} stands to everyone here? Only its process and number show now.`,
    );
    expect(offer?.actions.map((a) => a.label)).toEqual(["Show", "Not now"]);
  });

  it("asks nothing where the platform cannot say the conversation is the workspace's own", async () => {
    const said = await h.service.chat.unfurl(
      "slack",
      link(slackUser("U0APPROVER"), pageOf(atApproval.id)),
    );
    expect(previewsOf(said?.answer)).toHaveLength(1);
    expect(offerOf(said?.answer)).toBeUndefined();
  });

  it("shows where the case stands, dated, to the message it was posted in once its poster presses Show", async () => {
    const said = await h.service.chat.unfurl("slack", {
      ...link(slackUser("U0APPROVER"), pageOf(atApproval.id)),
      posted,
    });
    const offer = offerOf(said?.answer) as ChatCard;
    const press = (label: string, by = "U0APPROVER", channel = posted.conversationId) => {
      const button = offer.actions.find((a) => a.label === label);
      if (button?.kind !== "choose") throw new Error(`no ${label}`);
      return h.service.chat.receive("slack", {
        kind: "action",
        interactionId: `${label}-${by}-${channel}`,
        verb: "choose",
        data: button.data,
        user: slackUser(by),
        conversation: { serviceUrl: "https://slack.example.test/api/", conversationId: channel },
      });
    };
    const before = slack.unfurled.length;
    expect((await press("Not now"))?.summary).toBe(
      `Only Case ${atApproval.number} and its process show here.`,
    );
    expect(slack.unfurled).toHaveLength(before);
    expect((await press("Show"))?.summary).toBe(
      `Where Case ${atApproval.number} stands now shows to everyone here.`,
    );
    const shown = slack.unfurled.at(-1);
    expect(shown?.at).toEqual({ channel: posted.conversationId, ts: posted.messageId });
    expect(shown?.access).toEqual({ token: BOT_TOKEN });
    const card = previewsOf(shown?.answer)[0]?.card;
    expect(card?.summary).toMatch(
      new RegExp(
        `^Purchase request, Case ${atApproval.number}\\. In Decision\\. Waiting on .+ for Approval\\.$`,
      ),
    );
    expect(textOf(card)).toMatch(/As of \d+ \w+ \d{4}, \d{2}:\d{2}:\d{2} UTC\./);
    expect(textOf(card)).not.toMatch(/\byou\b/i);
    expect(textOf(card)).not.toContain("Pinecrest");
    // Another account, or another channel than the one asked about, shows nothing more.
    expect((await press("Show", "U0REQUESTR"))?.summary).toBe(
      "Only the case's process and number show here.",
    );
    expect((await press("Show", "U0APPROVER", "C0ELSEWHERE"))?.summary).toBe(
      "Only the case's process and number show here.",
    );
    expect(slack.unfurled.at(-1)).toBe(shown);
  });

  it("previews nothing of a case the Member who pasted it cannot read", async () => {
    // The requester reads only the cases they started or are asked on; the admin started this one.
    expect(
      await h.service.chat.unfurl("slack", link(slackUser("U0REQUESTR"), pageOf(adminsOwn.id))),
    ).toBeUndefined();
    // Of two pasted, only the one they can read.
    const both = await h.service.chat.unfurl(
      "slack",
      link(slackUser("U0REQUESTR"), pageOf(adminsOwn.id), pageOf(atApproval.id)),
    );
    expect(both && "previews" in both.answer && both.answer.previews.map((p) => p.url)).toEqual([
      pageOf(atApproval.id),
    ]);
  });

  it("offers an account not connected Connect, privately, and says nothing in a workspace no organization added", async () => {
    const offered = await h.service.chat.unfurl(
      "slack",
      link(slackUser("U0STRANGER"), pageOf(atApproval.id)),
    );
    expect(offered).toMatchObject({
      access: { token: BOT_TOKEN },
      answer: {
        connect: {
          url: expect.stringMatching(/\/chat\/connect\/[A-Za-z0-9_-]+$/),
          text: "Connect your Slack account to OfRecord to see previews of case links.",
        },
      },
    });
    expect(
      await h.service.chat.unfurl(
        "slack",
        link({ tenantId: "T0NOBODY01", userId: "U0APPROVER" }, pageOf(atApproval.id)),
      ),
    ).toBeUndefined();
  });

  it("says nothing for an address that is not one of this deployment's case pages, or a page whose project is not the case's", async () => {
    const user = slackUser("U0APPROVER");
    for (const url of [
      `https://elsewhere.example/projects/purchasing/cases/${atApproval.id}`,
      `${h.publicUrl}/projects/purchasing/cases`,
      `${h.publicUrl}/projects/another/cases/${atApproval.id}`,
      `${h.publicUrl}/projects/purchasing/cases/${uuidv7()}`,
    ])
      expect(await h.service.chat.unfurl("slack", link(user, url)), url).toBeUndefined();
  });

  it("previews in Teams for an account any organization's Member holds, found before a session is bound", async () => {
    const user: ChatUser = { tenantId: "kettle-tenant", userId: "teams-approver" };
    await h.sql("system", (tx) =>
      tx.execute(sql`INSERT INTO chat_identities (id, organization_id, actor_id, platform, tenant_id, user_id, basis, connect_nonce, created_by_actor_id)
        VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.people.approver.id}, 'teams', ${user.tenantId}, ${user.userId}, 'connected', ${uuidv7()}, ${h.people.approver.id})`),
    );
    const said = await h.service.chat.unfurl("teams", {
      ...link(user, pageOf(atApproval.id)),
      at: {},
    });
    expect(said?.access).toBeUndefined();
    expect(said && "previews" in said.answer && said.answer.previews[0]?.card.blocks).toEqual([]);
    expect(said && "previews" in said.answer && said.answer.offer).toBeUndefined();
    const stranger = await h.service.chat.unfurl("teams", {
      ...link({ tenantId: "kettle-tenant", userId: "someone-else" }, pageOf(atApproval.id)),
      at: {},
    });
    expect(stranger?.answer).toMatchObject({
      connect: { text: "Connect your Teams account to OfRecord to see previews of case links." },
    });
  });
});
