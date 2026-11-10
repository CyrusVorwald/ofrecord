import { approvalCard } from "@ofrecord/engine";
import type { ChatCard, ChatOAuth, ChatUser } from "@ofrecord/ports";
import { PortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { concernAtApproval, purchaseWithChecks } from "../testing/checks.ts";
import {
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  readOneByOne,
} from "../testing/harness.ts";
import { recordingChat } from "../testing/recording-chat.ts";
import { accessFor, sealState } from "./workspaces.ts";

/**
 * Approving from Slack through the same chat core as Teams (ADR 0014, section 4): an administrator
 * adds the app to a workspace by OAuth, whose bot token is sealed and sent with each call; a person
 * connects their own Slack account by signing in with Slack, never by an email address; the card
 * goes to them with the workspace's token; a press is recorded once by Slack's trigger id and
 * decided by a job as the person on channel `slack`; a token Slack ended is found and recorded;
 * and removing the workspace ends its token at Slack and disconnects its members.
 */
const TEAM = "T0KETTLE01";
const BOT_TOKEN = "xoxb-kettle-1";

/** Slack's OAuth as a stand-in: codes name what they grant; each sign-in names its nonce. */
function slackOAuth() {
  const signIns: { nonce: string }[] = [];
  const revoked: string[] = [];
  const oauth: ChatOAuth = {
    authorizeUrl: (kind, { state, redirectUri, nonce }) =>
      `https://slack.example.test/${kind}?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}&nonce=${nonce}`,
    async install({ code }) {
      if (code === "bad") throw new PortError("provider_error", "Slack answered invalid_code.");
      return {
        tenantId: code === "other" ? "T0OTHER001" : TEAM,
        teamId: code === "other" ? "T0OTHER001" : TEAM,
        name: code === "other" ? "Another workspace" : "Kettle Basin",
        scopes: ["chat:write", "im:write"],
        token: code === "other" ? "xoxb-other" : BOT_TOKEN,
      };
    },
    async signIn({ code, nonce }) {
      signIns.push({ nonce });
      const [team, user, name] = code.split(":");
      return { tenantId: team ?? "", userId: user ?? "", ...(name ? { name } : {}) };
    },
    async revoke({ token }) {
      revoked.push(token);
    },
  };
  return { oauth, signIns, revoked };
}

const describeDb = describe.skipIf(!hasDatabase());

describeDb("approval cards in Slack", () => {
  let h: Harness;
  const stand = slackOAuth();
  const chat = recordingChat("slack", stand.oauth);
  const approverUser: ChatUser = { tenantId: TEAM, userId: "U0APPROVER", name: "Ada Approver" };

  const status = (card: ChatCard | undefined) => card?.status?.text;
  const copyOf = (user: ChatUser) => {
    const found = chat.sent.findLast((s) => s.to.conversationId === `D${user.userId}`);
    if (!found) throw new Error(`no card to ${user.userId}`);
    return { ...found, card: found.cards.at(-1) as ChatCard };
  };

  /** The state an authorize URL carries, as Slack sends it back. */
  const stateOf = (url: string) => new URL(url).searchParams.get("state") ?? "";
  const authorize = async (
    person: "admin" | "approver" | "reviewer",
    kind: "install" | "sign-in",
  ) => stateOf(await h.service.chat.slackAuthorizeUrl(h.caller(person), kind));

  const press = (user: ChatUser, card: ChatCard, interactionId: string, platform = "slack") => {
    const button = card.actions.find((a) => a.kind === "decide" && a.label === "Approve");
    if (button?.kind !== "decide") throw new Error("no Approve button");
    return h.service.chat.receive(platform as "slack", {
      kind: "action",
      interactionId,
      verb: "decide",
      data: button.data,
      user,
      conversation: {
        serviceUrl: "https://slack.example.test/api/",
        conversationId: `D${user.userId}`,
      },
    });
  };

  beforeAll(async () => {
    h = await createHarness({ chat: { slack: chat } });
    // Checked by no check, so a card offers its one-press Approve; the card with concerns adds one.
    await purchaseWithChecks(h, {});
  });
  afterAll(async () => {
    await h?.close();
  });

  it("adds the workspace for an administrator from the state OfRecord sealed for them, and keeps its token sealed", async () => {
    expect(await h.run("list-chat-workspaces", "admin", {})).toEqual({
      slack: true,
      items: [],
      next_cursor: null,
    });
    await fails(h.run("list-chat-workspaces", "approver", {}), "not_permitted");
    // Nobody can connect a Slack account before a workspace is added.
    expect((await h.run<{ slack: boolean }>("list-chat-identities", "approver", {})).slack).toBe(
      false,
    );
    // Only an administrator is sent to Slack to add it.
    await fails(authorize("approver", "install"), "not_permitted");
    const state = await authorize("admin", "install");
    // Another member's return is refused before its state is opened or Slack is asked (quality E-7).
    await fails(
      h.run("add-chat-workspace", "approver", { platform: "slack", code: "c", state }),
      "not_permitted",
    );
    const row = await h.run<{ id: string; name: string; tenant_id: string }>(
      "add-chat-workspace",
      "admin",
      { platform: "slack", code: "c", state },
    );
    expect(row).toMatchObject({ platform: "slack", name: "Kettle Basin", tenant_id: TEAM });
    // Who added it, by name, in its answer and its listing (wave 7, slice C).
    const listed = await h.run<{ items: { added_by: string | null }[] }>(
      "list-chat-workspaces",
      "admin",
      {},
    );
    expect(listed.items.map((w) => w.added_by)).toEqual([
      (row as unknown as { added_by: string }).added_by,
    ]);
    expect((row as unknown as { added_by: string | null }).added_by).toBe("Avery Admin");
    // Added with the first two scopes alone: an administrator is asked to add it again for previews.
    expect((row as unknown as { needs_update: boolean }).needs_update).toBe(true);
    const stored = await h.sql("system", (tx) =>
      rows<{ token_sealed: string }>(
        tx,
        sql`SELECT token_sealed FROM chat_workspaces WHERE id = ${row.id}`,
      ),
    );
    // Kept sealed: the stored value is not the token, and opens to it only through the KMS port.
    expect(stored[0]?.token_sealed).not.toContain(BOT_TOKEN);
    expect(
      (await h.sql("system", (tx) => accessFor(tx, h.deps.ports.kms, "slack", TEAM)))?.access,
    ).toEqual({ token: BOT_TOKEN });
    expect(await h.auditDetails("chat_workspace.added", row.id)).toEqual([
      expect.objectContaining({ platform: "slack", tenant_id: TEAM, name: "Kettle Basin" }),
    ]);
    // A state is good for ten minutes.
    const late = await authorize("admin", "install");
    h.clock.advance(11 * 60_000);
    await fails(
      h.run("add-chat-workspace", "admin", { platform: "slack", code: "c", state: late }),
      "invalid",
    );
    expect((await h.run<{ slack: boolean }>("list-chat-identities", "approver", {})).slack).toBe(
      true,
    );
    // A state works once: its return replayed adds nothing again (exploratory X-N9).
    await fails(
      h.run("add-chat-workspace", "admin", { platform: "slack", code: "c", state }),
      "invalid",
      "This Add to Slack link has expired or is not yours. Choose Add to Slack again in settings.",
    );
  });

  it("refuses a workspace another organization already added, since Slack gives one token per app and workspace", async () => {
    // Static review C-1: removing it in one organization would end the token for the other.
    const elsewhere = await createHarness({ chat: { slack: chat } });
    try {
      const state = stateOf(
        await elsewhere.service.chat.slackAuthorizeUrl(elsewhere.caller("admin"), "install"),
      );
      await fails(
        elsewhere.run("add-chat-workspace", "admin", { platform: "slack", code: "c", state }),
        "conflict",
        "Kettle Basin is already added to another OfRecord organization. An admin there must remove it first.",
      );
      expect(
        (await elsewhere.run<{ items: unknown[] }>("list-chat-workspaces", "admin", {})).items,
      ).toEqual([]);
    } finally {
      await elsewhere.close();
    }
  });

  // A state sealed for another platform's callback opens nothing here (quality schemas, review 5).
  it("refuses a state sealed for Teams at Slack's install and sign-in", async () => {
    const teams = async (kind: "install" | "sign-in", person: "admin" | "approver") =>
      (
        await sealState(h.deps.ports.kms, {
          kind,
          platform: "teams",
          organization_id: h.organization.organizationId,
          actor_id: h.people[person].id,
          now: h.clock.now(),
        })
      ).state;
    await fails(
      h.run("add-chat-workspace", "admin", {
        platform: "slack",
        code: "c",
        state: await teams("install", "admin"),
      }),
      "invalid",
    );
    await expect(
      h.service.chat.slackSignedIn(h.caller("approver"), {
        code: `${TEAM}:${approverUser.userId}`,
        state: await teams("sign-in", "approver"),
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("connects a person's own account by Sign in with Slack, with the state's nonce, only in a workspace the organization added", async () => {
    const state = await authorize("approver", "sign-in");
    const row = await h.service.chat.slackSignedIn(h.caller("approver"), {
      code: `${TEAM}:${approverUser.userId}:Ada Approver`,
      state,
    });
    expect(row).toMatchObject({ platform: "slack", tenant_id: TEAM, display_name: "Ada Approver" });
    expect(stand.signIns.at(-1)?.nonce).toMatch(/^[0-9a-f-]{36}$/);
    // Another person's state does not connect an account to the approver.
    await expect(
      h.service.chat.slackSignedIn(h.caller("reviewer"), {
        code: `${TEAM}:U0REVIEWER`,
        state: await authorize("approver", "sign-in"),
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    // A workspace the organization never added connects nobody.
    await expect(
      h.service.chat.slackSignedIn(h.caller("reviewer"), {
        code: "T0STRANGER:U0REVIEWER",
        state: await authorize("reviewer", "sign-in"),
      }),
    ).rejects.toMatchObject({
      message:
        "Your organization has not added OfRecord to this Slack workspace. Ask an admin to add it in settings.",
    });
    // One account acts for one person.
    await expect(
      h.service.chat.slackSignedIn(h.caller("reviewer"), {
        code: `${TEAM}:${approverUser.userId}`,
        state: await authorize("reviewer", "sign-in"),
      }),
    ).rejects.toMatchObject({
      message:
        "This Slack account is connected to another member. They can disconnect it in their settings.",
    });
  });

  it("sends the card with the workspace's token, records a press once by Slack's trigger id, and decides as the person on channel slack", async () => {
    const approval = await h.purchaseToApproval({ vendor: "Slack card" });
    await h.drain();
    const { card, access } = copyOf(approverUser);
    expect(card.title).toBe("Slack card");
    expect(access[0]).toEqual({ token: BOT_TOKEN });
    const open = card.actions.find((a) => a.kind === "open");
    expect(open?.kind === "open" && new URL(open.url).searchParams.get("via")).toBe("slack");
    // A press reaching the Teams endpoint names no Slack copy.
    expect((await press(approverUser, card, "teams-press", "teams"))?.title).toBe(
      "This card no longer works",
    );
    const trigger = "1791780031.7464928735.4fd5bba3";
    expect(status(await press(approverUser, card, trigger))).toBe(approvalCard.recording);
    expect(status(await press(approverUser, card, trigger))).toBe(approvalCard.recording);
    await h.drain();
    const decisions = await h.sql("system", (tx) =>
      rows<{ channel: string; identification_method: string }>(
        tx,
        sql`SELECT channel, identification_method FROM decisions WHERE case_id = ${approval.case.id} AND outcome = 'Approve' AND channel <> 'api'`,
      ),
    );
    expect(decisions).toEqual([{ channel: "slack", identification_method: "chat_connected" }]);
    const entry = await h.sql("system", (tx) =>
      rows<{ idempotency_key: string; detail: { chat?: Record<string, unknown> } }>(
        tx,
        sql`SELECT idempotency_key, detail FROM case_history WHERE case_id = ${approval.case.id} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(entry[0]).toMatchObject({
      idempotency_key: `slack:${trigger}`,
      detail: {
        chat: {
          platform: "slack",
          tenant_id: TEAM,
          interaction_id: trigger,
          identity: "connected",
        },
      },
    });
    const history = await h.run("get-case-history", "approver", {
      project_id: h.organization.projectId,
      case_id: approval.case.id,
    });
    expect(JSON.stringify(history)).toMatch(/You chose Approve on Approval in Slack\./);
    const after = copyOf(approverUser);
    expect(status(after.card)).toMatch(/^You chose Approve on .+\.$/);
    expect(after.access.at(-1)).toEqual({ token: BOT_TOKEN });
    // A response URL's "Recording your decision…" that lands after the decision settled is drawn
    // over again, so Slack shows the outcome last; one that lands while it records changes nothing.
    const drawn = after.cards.length;
    const button = card.actions.find((a) => a.kind === "decide");
    const pressed = {
      kind: "action" as const,
      interactionId: trigger,
      verb: "decide",
      data: button?.kind === "decide" ? button.data : {},
      user: approverUser,
      conversation: { serviceUrl: "https://slack.example.test/api/", conversationId: "D0APPROVER" },
    };
    await h.service.chat.afterReply(pressed);
    await h.drain();
    expect(copyOf(approverUser).cards).toHaveLength(drawn + 1);
    expect(status(copyOf(approverUser).card)).toMatch(/^You chose Approve on .+\.$/);
  });

  it("decides nothing in one press while the checks found concerns: says them, and opens OfRecord to review and decide (clarity critique)", async () => {
    await concernAtApproval(h, "Slack concerns");
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Slack concerns");
    expect(card.actions.filter((a) => a.kind === "decide")).toEqual([]);
    expect(card.actions.at(-1)).toMatchObject({ kind: "open", label: "Review and decide" });
    const texts = card.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts).toContain(approvalCard.concerns(1));
    expect(texts).toContainEqual(
      expect.stringMatching(/^⚠ The check Vendor on quote found a concern\./),
    );
  });

  it("rewrites a card drawn while a decision that could not yet see it closed its Assignment", async () => {
    const started = await h.purchaseToApproval({ vendor: "Closed before stored" });
    const kms = h.deps.ports.kms;
    const decrypt = kms.decrypt;
    // Waits in this file's own database only, as the test cluster serves every run at once: one on
    // this Organization's events lock (an advisory lock's key is its class and object ids), and
    // one on another transaction.
    const eventsKey = sql`hashtextextended(${`events:${h.organization.organizationId}`}, 0)`;
    const waits = {
      events: sql`l.locktype = 'advisory' AND l.objsubid = 1
        AND l.classid::bigint = ((${eventsKey} >> 32) & 4294967295) AND l.objid::bigint = (${eventsKey} & 4294967295)`,
      transaction: sql`l.locktype = 'transactionid'`,
    };
    const until = async (wait: keyof typeof waits) => {
      for (;;) {
        const [found] = await h.sql("system", (tx) =>
          rows<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity s ON s.pid = l.pid
                 WHERE NOT l.granted AND s.datname = current_database() AND ${waits[wait]}`,
          ),
        );
        if (found?.n) return;
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    let raced: Promise<unknown> | undefined;
    // The decision closes the Assignment and looks for live copies while the post's first
    // transaction has not stored its copy, so it queues no rewrite, and waits to commit on the
    // Organization's events lock, held here. The post stores its copy and reads the Case's view with
    // the decision not yet in it; its preview of Approve then waits on the Case the decision holds,
    // the decision commits, and the preview is refused, so the copy goes out open, with no Approve.
    // Nothing moved the copy's revision: only the stored copy's Assignment status tells the post to
    // draw it again with the outcome. One job at a time, as the file has four sessions.
    kms.decrypt = async (input) => {
      if (!raced) {
        let release = () => {};
        let holding: Promise<unknown> = Promise.resolve();
        await new Promise<void>((held, failed) => {
          holding = h
            .sql("system", async (tx) => {
              await lockTx(tx, "events", h.organization.organizationId);
              held();
              await new Promise<void>((done) => {
                release = done;
              });
            })
            .catch(failed);
        });
        const deciding = h.decide("approver", started.case.id, "approval", "Approve");
        await until("events");
        raced = (async () => {
          try {
            await until("transaction");
          } finally {
            release();
          }
          await holding;
          await deciding;
        })();
      }
      return decrypt.call(kms, input);
    };
    try {
      await h.drain(h.service.worker({ id: `one-slot-${h.slug}`, concurrency: 1 }));
      await raced;
    } finally {
      kms.decrypt = decrypt;
    }
    await h.drain();
    const { cards } = copyOf(approverUser);
    expect(cards[0]?.title).toBe("Closed before stored");
    expect(status(cards[0])).toBeUndefined();
    expect(status(cards.at(-1))).toMatch(/^You chose Approve on .+\.$/);
    expect(cards.at(-1)?.actions.filter((a) => a.kind === "decide")).toEqual([]);
  });

  it("offers a stranger's account a connection beside the card, never in its place", async () => {
    await h.purchaseToApproval({ vendor: "Slack stranger" });
    await h.drain();
    const { card } = copyOf(approverUser);
    const answered = await press(
      { tenantId: TEAM, userId: "U0STRANGER" },
      card,
      "trigger-stranger",
    );
    expect(answered).toMatchObject({ aside: true, title: approvalCard.connectTitle("slack") });
    expect(answered?.blocks[0]).toEqual({
      kind: "text",
      text: approvalCard.notConnected("slack"),
    });
  });

  it("connects a stranger's link only when Slack signs in the very account it named", async () => {
    // Static review C-2: a guest presses a card and sends the link to an approver.
    await h.purchaseToApproval({ vendor: "Slack link" });
    await h.drain();
    const { card } = copyOf(approverUser);
    const stranger = { tenantId: TEAM, userId: "U0GUEST", name: "Ada Approver" };
    const answered = await press(stranger, card, "trigger-guest");
    const open = answered?.actions.find((a) => a.kind === "open");
    const link = open?.kind === "open" ? (new URL(open.url).pathname.split("/").at(-1) ?? "") : "";
    // The link alone connects nothing, over the API or anywhere else.
    await fails(
      h.run("connect-chat-identity", "reviewer", { token: link }),
      "invalid",
      "Open the connect link in a browser to confirm this Slack account is yours.",
    );
    // Confirmed on its page, it sends the reviewer to Slack, which signs in the reviewer's own account.
    const confirmed = await h.service.chat.confirmConnect(h.caller("reviewer"), link);
    if (confirmed.kind !== "slack") throw new Error("Slack confirms by signing in");
    await expect(
      h.service.chat.slackSignedIn(h.caller("reviewer"), {
        code: `${TEAM}:U0REVIEWER:Rowan Reviewer`,
        state: stateOf(confirmed.url),
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      message:
        "You signed in to Slack as Rowan Reviewer, but this connect link is for Ada Approver. Nothing was connected.",
    });
    expect(
      (await h.run<{ items: unknown[] }>("list-chat-identities", "reviewer", {})).items,
    ).toEqual([]);
    // The account's own owner, signed in by Slack, connects it, and the link then works no more.
    const again = await h.service.chat.confirmConnect(h.caller("reviewer"), link);
    const row = await h.service.chat.slackSignedIn(h.caller("reviewer"), {
      code: `${TEAM}:U0GUEST:Ada Approver`,
      state: stateOf(again.kind === "slack" ? again.url : ""),
    });
    expect(row).toMatchObject({ platform: "slack", tenant_id: TEAM });
    await expect(
      h.service.chat.slackSignedIn(h.caller("reviewer"), {
        code: `${TEAM}:U0GUEST:Ada Approver`,
        state: stateOf(again.kind === "slack" ? again.url : ""),
      }),
    ).rejects.toMatchObject({
      message: "This connect link was already used. Connect Slack again.",
    });
    await h.run("disconnect-chat-identity", "reviewer", { chat_identity_id: row.id });
  });

  it("records a workspace Slack ended as lost, audits the card it could not send, and sends nothing more with its token", async () => {
    chat.refusals.push({
      userId: approverUser.userId,
      error: new PortError("access_revoked", "Slack answered token_revoked."),
    });
    // The stored conversation is forgotten so the post opens one, which the refusal answers.
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE chat_identities SET service_url = NULL, conversation_id = NULL WHERE platform = 'slack'`,
      ),
    );
    chat.tried.length = 0;
    await h.purchaseToApproval({ vendor: "Token ended" });
    await h.drain();
    h.clock.advance(10 * 60_000);
    await h.drain();
    expect(chat.tried.filter((t) => t.userId === approverUser.userId)).toHaveLength(1);
    const lost = await h.sql("system", (tx) =>
      rows<{ kind: string }>(
        tx,
        sql`SELECT kind FROM audit_events WHERE kind IN ('chat_workspace.lost', 'chat.card_undelivered') ORDER BY occurred_at, id`,
      ),
    );
    expect(lost.map((r) => r.kind)).toEqual(["chat_workspace.lost", "chat.card_undelivered"]);
    expect((await h.run<{ items: unknown[] }>("list-chat-workspaces", "admin", {})).items).toEqual(
      [],
    );
    // Members stay connected, so adding the workspace again resumes their cards.
    await h.run("add-chat-workspace", "admin", {
      platform: "slack",
      code: "c",
      state: await authorize("admin", "install"),
    });
    await h.purchaseToApproval({ vendor: "Added again" });
    await h.drain();
    expect(copyOf(approverUser).card.title).toBe("Added again");
  });

  it("removes a workspace: its members disconnected at once, its token ended at Slack after the commit", async () => {
    const [workspace] = (
      await h.run<{ items: { id: string }[] }>("list-chat-workspaces", "admin", {})
    ).items;
    if (!workspace) throw new Error("no workspace");
    await fails(
      h.run("remove-chat-workspace", "approver", { chat_workspace_id: workspace.id }),
      "not_permitted",
    );
    expect(
      await h.run("remove-chat-workspace", "admin", { chat_workspace_id: workspace.id }),
    ).toEqual({ id: workspace.id, deleted: true });
    const identities = await h.run<{ items: unknown[]; slack: boolean }>(
      "list-chat-identities",
      "approver",
      {},
    );
    expect(identities).toMatchObject({ slack: false, items: [] });
    await h.drain();
    expect(stand.revoked).toEqual([BOT_TOKEN]);
    const cleared = await h.sql("system", (tx) =>
      rows<{ token_sealed: string | null }>(
        tx,
        sql`SELECT token_sealed FROM chat_workspaces WHERE id = ${workspace.id}`,
      ),
    );
    expect(cleared).toEqual([{ token_sealed: null }]);
    await fails(
      h.run("remove-chat-workspace", "admin", { chat_workspace_id: workspace.id }),
      "not_found",
    );
  });
});

describeDb("a Slack workspace's sealed token", () => {
  let h: Harness;
  const stand = slackOAuth();
  beforeAll(async () => {
    h = await createHarness({ chat: { slack: recordingChat("slack", stand.oauth) } });
  });
  afterAll(async () => {
    await h?.close();
  });

  const add = async (code: string) => {
    const url = await h.service.chat.slackAuthorizeUrl(h.caller("admin"), "install");
    const state = new URL(url).searchParams.get("state") ?? "";
    return h.run<{ id: string }>("add-chat-workspace", "admin", { platform: "slack", code, state });
  };
  const tokenOf = (tenantId: string) =>
    h.sql("system", (tx) => accessFor(tx, h.deps.ports.kms, "slack", tenantId));

  it("a workspace's token opens only for its own Organization and tenant, and the two page one a page", async () => {
    const kettle = await add("c");
    const other = await add("other");
    // By creation, one row a page (quality schemas A-16).
    const read = await readOneByOne<{ id: string }>(h, "list-chat-workspaces", "admin");
    expect(read.pages).toBe(2);
    expect(read.byOne.map((w) => w.id)).toEqual([kettle.id, other.id]);
    expect((await tokenOf(TEAM))?.access?.token).toBe(BOT_TOKEN);
    expect((await tokenOf("T0OTHER001"))?.access?.token).toBe("xoxb-other");
    // Each row's sealed token copied onto the other's row does not open there.
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE chat_workspaces w SET token_sealed = o.token_sealed
              FROM chat_workspaces o
             WHERE (w.id, o.id) IN ((${kettle.id}::uuid, ${other.id}::uuid), (${other.id}::uuid, ${kettle.id}::uuid))`,
      ),
    );
    await expect(tokenOf(TEAM)).rejects.toThrow();
    await expect(tokenOf("T0OTHER001")).rejects.toThrow();
  });
});
