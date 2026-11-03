import { approvalCard, noticeLead } from "@ofrecord/engine";
import { type ChatCard, type ChatUser, PortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { concernAtApproval, purchaseWithChecks } from "../testing/checks.ts";
import {
  atOnce,
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  untilWaiting,
} from "../testing/harness.ts";
import { recordingChat } from "../testing/recording-chat.ts";
import { sealConnect } from "./identities.ts";

/**
 * Approving from Teams through the chat core (ADR 0014, section 4), with a chat port that records
 * what it is asked to send: the card is the emailed page's content with the engine's confirmation
 * sentence, a press is recorded once and decided by a job as the person on channel `teams`, the
 * copy says approvalCard.recording until the server confirms, and every copy is rewritten to
 * the outcome, wherever it was decided.
 */
const describeDb = describe.skipIf(!hasDatabase());

describeDb("approval cards in Teams", () => {
  let h: Harness;
  const chat = recordingChat();
  const tenant = "72f988bf-86f1-41af-91ab-2d7cd011db47";
  const approverUser: ChatUser = {
    tenantId: tenant,
    userId: "aad-approver",
    name: "Avery Approver",
  };
  const conversation = {
    serviceUrl: "https://smba.example.test/teams/",
    conversationId: "a:approver",
  };

  type Member = "approver" | "reviewer" | CallerContext;
  const blair: ChatUser = { tenantId: tenant, userId: "aad-blair", name: "Blair Approver" };

  /**
   * Connects `member` to `user` as the page's confirm leaves it once the account gave back its code
   * (identities.ts), the conversation the card goes to `at`.
   */
  const linked = async (member: CallerContext, user: ChatUser, at = `a:${user.userId}`) =>
    h.run<{ id: string }>("connect-chat-identity", member, {
      token: await sealConnect(h.deps.ports.kms, {
        platform: "teams",
        user,
        conversation: { serviceUrl: conversation.serviceUrl, conversationId: at },
        now: h.clock.now(),
        provenFor: member.actor.id,
      }),
    });

  /** The reviewer's connected accounts, which these tests compare before and after. */
  const reviewerAccounts = async () =>
    (await h.run<{ items: unknown[] }>("list-chat-identities", "reviewer", {})).items;

  /** A Connect button's token for `user`, as the welcome card carries it. */
  const token = (user: ChatUser, at = conversation) =>
    sealConnect(h.deps.ports.kms, {
      platform: "teams",
      user,
      conversation: at,
      now: h.clock.now(),
    });

  /** The messages with a code OfRecord posted, newest last. */
  const codes: typeof chat.sent = [];

  /**
   * A link confirmed on its page by `person`: OfRecord posts a code to the account, and the pending
   * token the page keeps comes back with the code the account was sent.
   */
  const confirmed = async (person: Member, user: ChatUser) => {
    const caller = typeof person === "string" ? h.caller(person) : person;
    const done = await h.service.chat.confirmConnect(caller, await token(user));
    if (done.kind !== "code") throw new Error("Teams confirms by a code");
    const at = chat.sent.findLastIndex((s) => s.to.conversationId === conversation.conversationId);
    const posted = chat.sent[at];
    const title = posted?.cards.at(-1)?.title ?? "";
    const code = /(\d{3}) (\d{3})$/.exec(title)?.slice(1).join("") ?? "";
    // The code's message is kept apart, so `copyOf` finds the approval cards alone.
    if (posted) codes.push(...chat.sent.splice(at, 1));
    return { pending: done.pending, code };
  };

  const connect = async (person: Member, user: ChatUser) => {
    const { pending, code } = await confirmed(person, user);
    return h.run<{ id: string; basis: string }>("connect-chat-identity", person, {
      token: pending,
      code,
    });
  };

  /** The newest copy sent to a user, and its newest version; the approver's own conversation too. */
  const copyOf = (user: ChatUser) => {
    const theirs = [`a:${user.userId}`];
    if (user.userId === approverUser.userId) theirs.push(conversation.conversationId);
    const found = chat.sent.findLast((s) => theirs.includes(s.to.conversationId));
    if (!found) throw new Error(`no card to ${user.userId}`);
    return { ...found, card: found.cards.at(-1) as ChatCard };
  };

  const press = (user: ChatUser, card: ChatCard, interactionId: string, label = "Approve") => {
    const button = card.actions.find((a) => a.kind === "decide" && a.label === label);
    if (button?.kind !== "decide") throw new Error(`no ${label} button`);
    return h.service.chat.receive("teams", {
      kind: "action",
      interactionId,
      verb: "decide",
      data: button.data,
      user,
      conversation,
    });
  };

  const status = (card: ChatCard | undefined) => card?.status?.text;

  beforeAll(async () => {
    h = await createHarness({ chat: { teams: chat } });
    // Checked by no check, so a card offers its one-press Approve; the card with concerns adds one.
    await purchaseWithChecks(h, {});
    // Each card test starts its own case for these two approvers, connected from the start.
    await linked(h.caller("approver"), approverUser, conversation.conversationId);
    await linked(await h.addMember("approver-2", "Blair Approver", "Approver"), blair);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("connects a Teams account once its page confirmed it and the account gave back the code OfRecord sent it", async () => {
    const casey = await h.addMember("connector", "Casey Connector");
    // What the reviewer had connected before, which another member's connection never changes.
    const reviewers = await reviewerAccounts();
    const caseyUser: ChatUser = { tenantId: tenant, userId: "aad-casey", name: "Casey in Teams" };
    // A link heard in chat proves nothing about who opens it (static review C-2).
    await fails(
      h.run("connect-chat-identity", casey, { token: await token(caseyUser) }),
      "invalid",
      "Open the connect link in a browser to confirm this Teams account is yours.",
    );
    const { pending, code } = await confirmed(casey, caseyUser);
    expect(code).toMatch(/^\d{6}$/);
    // The code went to the account's own conversation, naming who is connecting it.
    expect(codes.at(-1)?.cards.at(-1)?.blocks).toEqual([
      expect.objectContaining({
        text: approvalCard.connectCode("000000", "Casey Connector").lines[0],
      }),
      expect.objectContaining({
        text: approvalCard.connectCode("000000", "Casey Connector").lines[1],
      }),
    ]);
    const wrong = code === "000000" ? "111111" : "000000";
    await fails(
      h.run("connect-chat-identity", casey, { token: pending, code: wrong }),
      "invalid",
      "That code is not the one OfRecord sent to this Teams account. Check the code and enter it again.",
    );
    // A pending token is the confirming person's alone.
    await fails(
      h.run("connect-chat-identity", "reviewer", { token: pending, code }),
      "invalid",
      "This connect link was confirmed by another member. Choose Connect in Teams again.",
    );
    const row = await h.run<{ id: string; basis: string; tenant_id: string; display_name: string }>(
      "connect-chat-identity",
      casey,
      { token: pending, code: `${code.slice(0, 3)} ${code.slice(3)}` },
    );
    expect(row).toMatchObject({
      basis: "connected",
      tenant_id: tenant,
      display_name: "Casey in Teams",
    });
    await fails(
      h.run("connect-chat-identity", casey, { token: pending, code }),
      "invalid",
      "This connect link was already used. Choose Connect in Teams again.",
    );
    // One account acts for one person, though another member never reads whose it is.
    await fails(
      connect("reviewer", caseyUser),
      "invalid",
      "This Teams account is connected to another member. They can disconnect it in their settings.",
    );
    const listed = await h.run<{ teams: boolean; items: { id: string }[] }>(
      "list-chat-identities",
      casey,
      {},
    );
    expect(listed).toEqual({
      teams: true,
      teams_tab: false,
      slack: false,
      items: [expect.objectContaining({ id: row.id, platform: "teams" })],
    });
    expect(await reviewerAccounts()).toEqual(reviewers);
    expect(await h.auditDetails("chat_identity.connected", row.id)).toEqual([
      { platform: "teams", tenant_id: tenant, user_id: "aad-casey", proof: "code" },
    ]);
  });

  it("never connects a stranger's account to the person who opened their link without the code their account was sent", async () => {
    // A guest presses a card and sends the link to an approver (static review C-2): the code goes
    // to the guest's own conversation, so the approver's page cannot finish without it.
    const guest = { tenantId: tenant, userId: "aad-guest", name: "Avery Approver" };
    const before = await reviewerAccounts();
    const { pending, code } = await confirmed("reviewer", guest);
    for (const guess of ["123456", "654321"].filter((g) => g !== code))
      await fails(
        h.run("connect-chat-identity", "reviewer", { token: pending, code: guess }),
        "invalid",
      );
    expect(await reviewerAccounts()).toEqual(before);
  });

  it("refuses a Connect button's token once its ten minutes are over", async () => {
    const sealed = await token({ tenantId: tenant, userId: "aad-late" });
    h.clock.advance(11 * 60_000);
    await fails(
      h.run("connect-chat-identity", "reviewer", { token: sealed }),
      "invalid",
      "This connect link has expired. It works for 10 minutes. Choose Connect in Teams again.",
    );
    await fails(h.run("connect-chat-identity", "reviewer", { token: "not-a-token" }), "invalid");
  });

  it("rewrites a card whose Assignment closed while it was being posted, so no live button stays", async () => {
    const started = await h.purchaseToApproval({ vendor: "Closed while posting" });
    const post = chat.post;
    let decided = false;
    // The decision lands, and its rewrite runs, after the platform took the post but before the
    // post's message is stored, as it may with several job slots.
    chat.post = async (to, card) => {
      const sent = await post(to, card);
      if (!decided && to.user.userId === approverUser.userId) {
        decided = true;
        await h.decide("approver", started.case.id, "approval", "Approve");
        await h.drain();
      }
      return sent;
    };
    try {
      await h.drain();
    } finally {
      chat.post = post;
    }
    await h.drain();
    expect(decided).toBe(true);
    const { card } = copyOf(approverUser);
    expect(card.actions.filter((a) => a.kind === "decide")).toEqual([]);
  });

  it("sends the new Assignment's card: the emailed page's content, the confirmation sentence beside Approve, Return and Reject left to OfRecord", async () => {
    await h.purchaseToApproval({ vendor: "Teams card" });
    await h.drain();
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Teams card");
    expect(card.summary).toBe(
      `${noticeLead("assigned", { requirement: "Approval", caseNumber: 1 })[0]} Teams card.`,
    );
    expect(card.eyebrow).toBe(`Org ${h.slug}`);
    const decide = card.actions.filter((a) => a.kind === "decide");
    expect(decide).toEqual([
      expect.objectContaining({
        label: "Approve",
        confirmation: expect.stringMatching(/^Approve ends Case \d+ as approved\.$/),
      }),
    ]);
    expect(card.actions.at(-1)).toMatchObject({ kind: "open", label: "Open in OfRecord" });
    const texts = card.blocks.flatMap((b) =>
      b.kind === "text" || b.kind === "heading" ? [b.text] : [],
    );
    expect(texts).toContain("Approval");
    expect(texts).toContain(approvalCard.elsewhere(["Return", "Reject"]));
    // The decision's conditions, short, the rest linked out; with no check on the case, every one
    // is met (the card with concerns is its own test).
    const conditions = texts.filter((t) => /^[✓○] /.test(t));
    expect(conditions).toEqual([
      "✓ The Reviewed milestone is reached.",
      "✓ You did not submit this case or decide Quote.",
      expect.stringMatching(/^✓ It is due on /),
    ]);
    expect(texts.filter((t) => /^[✓○] /.test(t))).toHaveLength(3);
    // Headed by the engine's one line, as the page and the emailed page head them.
    const summary = texts.indexOf("Ready to decide.");
    expect(summary).toBeGreaterThan(-1);
    expect(summary).toBeLessThan(texts.indexOf("✓ The Reviewed milestone is reached."));
    const muted = card.blocks
      .filter((b) => b.kind === "text" && b.muted)
      .map((b) => b.kind === "text" && b.text);
    expect(muted).toContain("✓ The Reviewed milestone is reached.");
    const facts = card.blocks.find((b) => b.kind === "facts");
    expect(facts).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ label: "Amount", value: "30,000.00 USD" }),
      ]),
    });
    const evidence = card.blocks.find((b) => b.kind === "links");
    expect(
      evidence?.kind === "links" &&
        evidence.items.map((i) => new URL(i.url).searchParams.has("file")),
    ).toEqual(expect.arrayContaining([true]));
    expect(card.refresh).toEqual({ o: h.organization.organizationId, c: expect.any(String) });
  });

  it("decides nothing in one press while the checks found concerns: says them, and opens OfRecord to review and decide (clarity critique)", async () => {
    const caseId = await concernAtApproval(h, "Teams concerns");
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Teams concerns");
    expect(card.actions.filter((a) => a.kind === "decide")).toEqual([]);
    expect(card.actions.at(-1)).toMatchObject({ kind: "open", label: "Review and decide" });
    const texts = card.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts).toContain(approvalCard.concerns(1));
    expect(texts).toContainEqual(
      expect.stringMatching(/^⚠ The check Vendor on quote found a concern\./),
    );
    expect(caseId).toBeTruthy();
  });

  it("records a press once, answers Recording your decision… with no button, and decides as the person on channel teams", async () => {
    const approval = await h.purchaseToApproval({ vendor: "Pressed once" });
    await h.drain();
    const before = copyOf(approverUser);
    expect(before.card.title).toBe("Pressed once");
    const answered = await press(approverUser, before.card, "press-1");
    expect(status(answered)).toBe(approvalCard.recording);
    expect(answered?.actions).toEqual([]);
    // Teams retries a press it did not hear answered: the same interaction records nothing twice.
    const again = await press(approverUser, before.card, "press-1");
    expect(status(again)).toBe(approvalCard.recording);
    const pressed = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT id FROM chat_interactions WHERE interaction_id = 'press-1'`),
    );
    expect(pressed).toHaveLength(1);
    await h.drain();
    const entry = await h.sql("system", (tx) =>
      rows<{
        channel: string;
        detail: { chat?: Record<string, unknown> };
        idempotency_key: string;
      }>(
        tx,
        sql`SELECT channel, detail, idempotency_key FROM case_history WHERE case_id = ${approval.case.id} ORDER BY sequence DESC LIMIT 1`,
      ),
    );
    expect(entry[0]).toMatchObject({
      channel: "teams",
      idempotency_key: "teams:press-1",
      detail: {
        chat: {
          platform: "teams",
          tenant_id: tenant,
          conversation_id: "a:approver",
          activity_id: before.messageId,
          interaction_id: "press-1",
          identity: "connected",
        },
      },
    });
    const history = await h.run("get-case-history", "approver", {
      project_id: h.organization.projectId,
      case_id: approval.case.id,
    });
    expect(JSON.stringify(history)).toMatch(/You chose Approve on Approval in Teams\./);
    // The copy is rewritten to what the server recorded, with no decision button left.
    const after = copyOf(approverUser).card;
    expect(status(after)).toMatch(/^You chose Approve on \d+ \w+ \d{4}\.$/);
    expect(after.actions.filter((a) => a.kind === "decide")).toEqual([]);
    // A late retry of the same press answers the recorded outcome.
    expect(status(await press(approverUser, before.card, "press-1"))).toBe(status(after));
  });

  it("rewrites every copy of a pool's card when one person decides on the web, naming who decided to the others", async () => {
    const pool = await h.purchaseToApproval({ vendor: "Pool card" });
    await h.drain();
    const blairs = chat.sent.findLast((s) => s.to.conversationId === "a:aad-blair");
    expect(blairs?.cards[0]?.title).toBe("Pool card");
    await h.decide("approver", pool.case.id, "approval", "Approve");
    await h.drain();
    expect(status(blairs?.cards.at(-1))).toMatch(/^Ada Approver chose Approve on .+\.$/);
    expect(status(copyOf(approverUser).card)).toMatch(/^You chose Approve on .+\.$/);
  });

  it("says a press another person's decision beat was not recorded", async () => {
    // Exploratory X-N10: the copy said only who decided, never that the press was lost.
    const pool = await h.purchaseToApproval({ vendor: "Lost race" });
    await h.drain();
    const blairs = chat.sent.findLast(
      (s) => s.to.conversationId === "a:aad-blair" && s.cards[0]?.title === "Lost race",
    );
    if (!blairs) throw new Error("no card to Blair");
    const button = blairs.cards.at(-1)?.actions.find((a) => a.kind === "decide");
    if (button?.kind !== "decide") throw new Error("no Approve button");
    const answered = await h.service.chat.receive("teams", {
      kind: "action",
      interactionId: "press-lost",
      verb: "decide",
      data: button.data,
      user: blair,
      conversation: { serviceUrl: conversation.serviceUrl, conversationId: "a:aad-blair" },
    });
    expect(status(answered)).toBe(approvalCard.recording);
    await h.decide("approver", pool.case.id, "approval", "Approve");
    await h.drain();
    expect(status(blairs.cards.at(-1))).toMatch(
      /^Your Approve was not recorded\. Ada Approver chose Approve on .+\.$/,
    );
  });

  it("decides nothing for an Outcome the card did not offer, though the press names it", async () => {
    // Static review C-5: a Teams client can edit Action.Execute's data.
    const forged = await h.purchaseToApproval({ vendor: "Forged outcome" });
    await h.drain();
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Forged outcome");
    const button = card.actions.find((a) => a.kind === "decide" && a.label === "Approve");
    if (button?.kind !== "decide") throw new Error("no Approve button");
    await h.service.chat.receive("teams", {
      kind: "action",
      interactionId: "press-forged",
      verb: "decide",
      data: { ...button.data, outcome: "Reject" },
      user: approverUser,
      conversation,
    });
    await h.drain();
    const texts = copyOf(approverUser).card.blocks.flatMap((b) =>
      b.kind === "text" ? [b.text] : [],
    );
    expect(texts).toContain(approvalCard.openToDecide);
    const decisions = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM decisions WHERE case_id = ${forged.case.id} AND outcome = 'Reject'`,
      ),
    );
    expect(decisions).toEqual([]);
  });

  it("refuses a press from an account that is not the one the card was sent to, offering to connect it", async () => {
    const pending = await h.purchaseToApproval({ vendor: "Stranger" });
    await h.drain();
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Stranger");
    expect(pending.case.id).toBeDefined();
    const stranger = { tenantId: tenant, userId: "aad-stranger" };
    const answered = await press(stranger, card, "press-stranger");
    expect(answered?.title).toBe(approvalCard.connectTitle("teams"));
    expect(answered?.blocks[0]).toEqual({
      kind: "text",
      text: approvalCard.notConnected("teams"),
    });
    expect(answered?.actions[0]).toMatchObject({
      kind: "open",
      label: "Connect",
      url: expect.stringContaining("/chat/connect/"),
    });
    // The card's own copy still stands.
    const refreshed = await h.service.chat.receive("teams", {
      kind: "action",
      interactionId: "r-1",
      verb: "refresh",
      data: card.refresh ?? {},
      user: approverUser,
      conversation,
    });
    expect(refreshed?.actions.some((a) => a.kind === "decide")).toBe(true);
  });

  it("shows a copy pressed on a case that changed since as it now stands, saying so, never deciding on what it showed", async () => {
    const pending = await h.purchaseToApproval({ vendor: "Changed" });
    await h.drain();
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Changed");
    const shown = card.blocks.find((b) => b.kind === "links");
    // Another quote and justification arrive, so the Case moves past the version the copy showed.
    await h.bindQuoteAndJustification(pending.case.id);
    expect(status(await press(approverUser, card, "press-stale"))).toBe(approvalCard.recording);
    await h.drain();
    const again = copyOf(approverUser).card;
    expect(again.status).toBeUndefined();
    const texts = again.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
    expect(texts).toContain(approvalCard.changed);
    const now = again.blocks.find((b) => b.kind === "links");
    expect(now?.kind === "links" && shown?.kind === "links" && now.items.length).toBeGreaterThan(
      shown?.kind === "links" ? shown.items.length : 0,
    );
    // The copy now shows the case as it stands, so a press decides on that.
    await press(approverUser, again, "press-fresh");
    await h.drain();
    expect(status(copyOf(approverUser).card)).toMatch(/^You chose Approve on .+\.$/);
  });

  it("decides a press on what its own drawing showed, so a refresh on another device never moves it", async () => {
    const pending = await h.purchaseToApproval({ vendor: "Two devices" });
    await h.drain();
    const phone = copyOf(approverUser).card;
    expect(phone.title).toBe("Two devices");
    const decideData = (card: ChatCard | undefined) =>
      card?.actions.find((a) => a.kind === "decide")?.data as Record<string, string> | undefined;
    // The phone's drawing carries the version and Evidence it showed.
    expect(decideData(phone)).toMatchObject({ v: expect.stringMatching(/^\d+$/) });
    // Another quote and justification arrive, and the desktop, showing the same message, refreshes.
    await h.bindQuoteAndJustification(pending.case.id);
    const desktop = await h.service.chat.receive("teams", {
      kind: "action",
      interactionId: "r-desktop",
      verb: "refresh",
      data: phone.refresh ?? {},
      user: approverUser,
      conversation,
    });
    expect(Number(decideData(desktop)?.v)).toBeGreaterThan(Number(decideData(phone)?.v));
    expect(decideData(desktop)?.e).not.toBe(decideData(phone)?.e);
    // A press on the phone's older drawing is never recorded against Evidence it did not show.
    expect(status(await press(approverUser, phone, "press-phone"))).toBe(approvalCard.recording);
    await h.drain();
    const decided = () =>
      h.sql("system", (tx) =>
        rows(
          tx,
          sql`SELECT outcome FROM decisions WHERE case_id = ${pending.case.id} AND channel = 'teams'`,
        ),
      );
    expect(await decided()).toEqual([]);
    const again = copyOf(approverUser).card;
    expect(again.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []))).toContain(
      approvalCard.changed,
    );
    // The desktop's drawing showed the case as it stands, so a press there decides.
    if (!desktop) throw new Error("no refreshed drawing");
    await press(approverUser, desktop, "press-desktop");
    await h.drain();
    expect(await decided()).toEqual([{ outcome: "Approve" }]);
  });

  it("asks the person to sign in in OfRecord where decisions need it and the account was only connected", async () => {
    await h.purchaseToApproval({ vendor: "Sign in" });
    await h.drain();
    h.deps.defaults.require_sign_in_for_decisions = true;
    try {
      const { card } = copyOf(approverUser);
      expect(card.title).toBe("Sign in");
      const refreshed = await h.service.chat.receive("teams", {
        kind: "action",
        interactionId: "r-2",
        verb: "refresh",
        data: card.refresh ?? {},
        user: approverUser,
        conversation,
      });
      expect(refreshed?.actions.filter((a) => a.kind === "decide")).toEqual([]);
      const texts = refreshed?.blocks.flatMap((b) => (b.kind === "text" ? [b.text] : []));
      expect(texts).toContain(approvalCard.signIn);
      // A press sent anyway is refused by the job with the same sentence, never recorded.
      const answered = await press(approverUser, card, "press-sign-in");
      expect(status(answered)).toBe(approvalCard.recording);
      await h.drain();
      expect(status(copyOf(approverUser).card)).toBe(approvalCard.signIn);
    } finally {
      h.deps.defaults.require_sign_in_for_decisions = false;
    }
  });

  it("counts a same-tenant Entra account as signed in, written at sign-in", async () => {
    await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "reviewer",
        email: h.people.reviewer.email,
        emailVerified: true,
        entra: { tenantId: tenant, objectId: "aad-reviewer" },
      },
    });
    const listed = await h.run<{ items: { basis: string; tenant_id: string }[] }>(
      "list-chat-identities",
      "reviewer",
      {},
    );
    expect(listed.items).toEqual([
      expect.objectContaining({ basis: "entra_same_tenant", tenant_id: tenant }),
    ]);
  });

  it("gives an account back to the person whose own Entra sign-in proves it, from another member's connection", async () => {
    // A stranger's connection proved only that someone opened a link (static review C-2).
    const account = { tenantId: tenant, userId: "aad-taken", name: "Riley in Teams" };
    const held = await connect("approver", account);
    await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "requester",
        email: h.people.requester.email,
        emailVerified: true,
        entra: { tenantId: tenant, objectId: "aad-taken" },
      },
    });
    const mine = await h.run<{ items: { basis: string; tenant_id: string }[] }>(
      "list-chat-identities",
      "requester",
      {},
    );
    expect(mine.items).toEqual([expect.objectContaining({ basis: "entra_same_tenant" })]);
    const theirs = await h.run<{ items: { id: string }[] }>("list-chat-identities", "approver", {});
    expect(theirs.items.map((i) => i.id)).not.toContain(held.id);
    expect(await h.auditDetails("chat_identity.revoked", held.id)).toEqual([
      { reason: "entra_sign_in", taken_by_actor_id: h.people.requester.id },
    ]);
  });

  it("gives an account back once when two of its owner's Entra sign-ins arrive at once (review S1)", async () => {
    const account = { tenantId: tenant, userId: "aad-raced", name: "Riley in Teams" };
    const held = await connect("approver", account);
    const signIn = () =>
      h.service.signIn({
        organizationSlug: h.slug,
        claims: {
          issuer: "https://idp.test",
          subject: "requester",
          email: h.people.requester.email,
          emailVerified: true,
          entra: { tenantId: tenant, objectId: "aad-raced" },
        },
      });
    const both = await atOnce(
      h,
      "system",
      sql`SELECT 1 FROM chat_identities WHERE id = ${held.id} FOR UPDATE`,
      [signIn, signIn],
    );
    expect(both.map((b) => b.status)).toEqual(["fulfilled", "fulfilled"]);
    const live = await h.sql("system", (tx) =>
      rows<{ actor_id: string }>(
        tx,
        sql`SELECT actor_id FROM chat_identities
             WHERE tenant_id = ${tenant} AND user_id = 'aad-raced' AND revoked_at IS NULL`,
      ),
    );
    expect(live).toEqual([{ actor_id: h.people.requester.id }]);
    expect(await h.auditDetails("chat_identity.revoked", held.id)).toHaveLength(1);
  });

  it("answers two connections of the same account at once by its owner with no server error (review S1)", async () => {
    const account = { tenantId: tenant, userId: "aad-twice", name: "Avery in Teams" };
    const first = await connect("approver", account);
    const a = await confirmed("approver", account);
    const b = await confirmed("approver", account);
    const connectWith = (c: { pending: string; code: string }) => () =>
      h.run<{ id: string }>("connect-chat-identity", "approver", {
        token: c.pending,
        code: c.code,
      });
    const both = await atOnce(
      h,
      "system",
      sql`SELECT 1 FROM chat_identities WHERE id = ${first.id} FOR UPDATE`,
      // The second a second later, so the two would write different instants.
      [
        connectWith(a),
        async () => {
          await untilWaiting(h, sql`wait_event_type = 'Lock'`);
          h.clock.advance(1000);
          return connectWith(b)();
        },
      ],
    );
    // One connects; the other finds the account taken by the first, a 400, never a 500.
    const ended = both.map((x) =>
      x.status === "fulfilled" ? "connected" : `${x.reason?.code}: ${x.reason?.message}`,
    );
    expect(ended).toContain("connected");
    for (const e of ended) expect(e).toMatch(/^(connected|invalid: )/);
    const live = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM chat_identities
             WHERE tenant_id = ${tenant} AND user_id = 'aad-twice' AND revoked_at IS NULL`,
      ),
    );
    expect(live).toHaveLength(1);
    // The approver's cards go to their newest account, so this one goes again.
    await h.run("disconnect-chat-identity", "approver", { chat_identity_id: live[0]?.id });
  });

  it("signs the same person in to OfRecord's tab in Teams by the tenant and object id stored at sign-in, and no one else", async () => {
    await h.service.signIn({
      organizationSlug: h.slug,
      claims: {
        issuer: "https://idp.test",
        subject: "reviewer",
        email: h.people.reviewer.email,
        emailVerified: true,
        entra: { tenantId: tenant, objectId: "aad-reviewer" },
      },
    });
    const signedIn = await h.service.signInFromTeamsTab({
      organizationSlug: h.slug,
      tenantId: tenant,
      objectId: "aad-reviewer",
    });
    expect(signedIn.actor.id).toBe(h.people.reviewer.id);
    // A connected account is not the tenant's sign-in, and an unknown person is no one.
    for (const objectId of ["aad-approver", "aad-nobody"])
      await expect(
        h.service.signInFromTeamsTab({ organizationSlug: h.slug, tenantId: tenant, objectId }),
      ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      h.service.signInFromTeamsTab({
        organizationSlug: h.slug,
        tenantId: "another-tenant",
        objectId: "aad-reviewer",
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("says OfRecord could not record a decision whose job ran out of attempts", async () => {
    const pending = await h.purchaseToApproval({ vendor: "Out of attempts" });
    await h.drain();
    const { card } = copyOf(approverUser);
    expect(card.title).toBe("Out of attempts");
    expect(pending.case.id).toBeDefined();
    await press(approverUser, card, "press-failed");
    // A worker whose registry is away: the decide fails each try until its attempts run out.
    const away = h.service.worker({
      id: `test-away-${h.slug}`,
      organizations: [h.organization.organizationId],
      registryCall: async () => {
        throw new Error("The registry is away.");
      },
    });
    for (let attempt = 0; attempt < 4; attempt++) {
      await away.runOnce();
      // Past the longest backoff, an hour, so the next try is due.
      h.clock.advance(2 * 3_600_000);
    }
    await h.drain();
    expect(status(copyOf(approverUser).card)).toBe(approvalCard.failed);
  });

  it("opens a new conversation when Teams says the stored one is gone, and audits a card the app cannot deliver", async () => {
    const gone = (code: string) => new PortError("gone", `Teams answered 404 ${code}.`);
    const identity = () =>
      h.sql("system", (tx) =>
        rows<{ conversation_id: string | null }>(
          tx,
          sql`SELECT conversation_id FROM chat_identities WHERE actor_id = ${h.people.approver.id} AND revoked_at IS NULL`,
        ),
      );
    expect((await identity())[0]?.conversation_id).toBe("a:approver");
    chat.refusals.push({ userId: approverUser.userId, error: gone("ConversationNotFound") });
    chat.tried.length = 0;
    await h.purchaseToApproval({ vendor: "Conversation gone" });
    await h.drain();
    h.clock.advance(10 * 60_000);
    await h.drain();
    const approverTries = () =>
      chat.tried.filter((t) => t.userId === approverUser.userId).map((t) => t.conversation);
    // The stored conversation was tried, found gone and forgotten; the next try opened a new one.
    expect(approverTries()).toEqual([
      expect.objectContaining({ conversationId: "a:approver" }),
      undefined,
    ]);
    expect(copyOf(approverUser).card.title).toBe("Conversation gone");
    expect((await identity())[0]?.conversation_id).toBe("a:aad-approver");
    // The app removed or blocked: no conversation opens, so the card is audited and not tried again.
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE chat_identities SET service_url = NULL, conversation_id = NULL WHERE actor_id = ${h.people.approver.id}`,
      ),
    );
    chat.refusals.push({
      userId: approverUser.userId,
      error: gone("BotNotInConversationRoster"),
    });
    chat.tried.length = 0;
    await h.purchaseToApproval({ vendor: "App removed" });
    await h.drain();
    h.clock.advance(10 * 60_000);
    await h.drain();
    expect(approverTries()).toEqual([undefined]);
    const audited = await h.sql("system", (tx) =>
      rows<{ affected_actor_id: string | null; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT affected_actor_id, detail FROM audit_events WHERE kind = 'chat.card_undelivered'`,
      ),
    );
    expect(audited).toEqual([
      {
        affected_actor_id: h.people.approver.id,
        detail: expect.objectContaining({
          platform: "teams",
          recipient_actor_id: h.people.approver.id,
          said: "Teams answered 404 BotNotInConversationRoster.",
        }),
      },
    ]);
    // The approver's conversation as the other tests find it.
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE chat_identities SET service_url = ${conversation.serviceUrl}, conversation_id = ${conversation.conversationId}
             WHERE actor_id = ${h.people.approver.id} AND revoked_at IS NULL`,
      ),
    );
  });

  it("closes the open copies of an account its owner disconnects, so none keeps a button", async () => {
    // Exploratory X-N11.
    const dale = await h.addMember("approver-3", "Dale Approver", "Approver");
    const daleUser: ChatUser = { tenantId: tenant, userId: "aad-dale", name: "Dale Approver" };
    const mine = await linked(dale, daleUser);
    await h.purchaseToApproval({ vendor: "Disconnected" });
    await h.drain();
    expect(copyOf(daleUser).card.title).toBe("Disconnected");
    await h.run("disconnect-chat-identity", dale, { chat_identity_id: mine.id });
    await h.drain();
    const after = copyOf(daleUser).card;
    expect(status(after)).toBe(approvalCard.disconnected("teams"));
    expect(after.actions.filter((a) => a.kind === "decide")).toEqual([]);
  });

  it("ends a removed member's connections", async () => {
    const eli = await h.addMember("leaver", "Eli Leaver");
    await linked(eli, { tenantId: tenant, userId: "aad-eli", name: "Eli in Teams" });
    const live = () =>
      h.sql("system", (tx) =>
        rows<{ member_id: string }>(
          tx,
          sql`SELECT m.id AS member_id FROM chat_identities c JOIN members m ON m.actor_id = c.actor_id
               WHERE c.actor_id = ${eli.actor.id} AND c.revoked_at IS NULL`,
        ),
      );
    const [connected] = await live();
    await h.run("remove-member", "admin", { member_id: connected?.member_id });
    expect(await live()).toEqual([]);
  });

  it("disconnects an account its owner names, and no other", async () => {
    const mine = await connect("reviewer", { tenantId: tenant, userId: "aad-reviewer-2" });
    await fails(
      h.run("disconnect-chat-identity", "admin", { chat_identity_id: mine.id }),
      "not_found",
    );
    expect(
      await h.run("disconnect-chat-identity", "reviewer", { chat_identity_id: mine.id }),
    ).toEqual({
      id: mine.id,
      disconnected: true,
    });
    await fails(
      h.run("disconnect-chat-identity", "reviewer", { chat_identity_id: mine.id }),
      "not_found",
    );
  });
});
