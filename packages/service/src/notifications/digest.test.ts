import type { NotificationPreferences } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
} from "../testing/harness.ts";
import { clockIn, nextDigestSlot, SEND_DIGESTS_JOB, sendDigests, startDigests } from "./digest.ts";

/**
 * Notification settings and the daily summary (docs/api-surface.md, Notices): a mention, a reply,
 * and a raised ceiling wait for the summary unless the person chose otherwise, the kinds that ask
 * for work are always sent at once, and the summary comes at 08:00 where each person is, once a day.
 */
describe.skipIf(!hasDatabase())("notification settings and the daily summary", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  const at = (person: Person) => mentionMarkdown(h.people[person].displayName, h.people[person].id);
  const settings = (person: Person) =>
    h.run<NotificationPreferences>("get-notification-preferences", person, {});
  const set = (person: Person, input: Record<string, unknown>) =>
    h.run<NotificationPreferences>("update-notification-preferences", person, input);
  const mention = async (person: Person, vendor: string) => {
    const caseId = (await h.startPurchase({ amount: "10", vendor })).case.id;
    const comment = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: `${at(person)}, see the quote for ${vendor}.`,
    });
    return { caseId, commentId: comment.id };
  };
  type Notice = {
    id: string;
    kind: string;
    held: boolean;
    sent_at: Date | null;
    drop_reason: string | null;
    detail: Record<string, unknown>;
  };
  const noticesOf = (where: ReturnType<typeof sql>) =>
    h.sql("system", (tx) =>
      rows<Notice>(
        tx,
        sql`SELECT id, kind, held, sent_at, drop_reason, detail FROM notifications WHERE ${where} ORDER BY created_at, id`,
      ),
    );
  const aboutComment = (id: string) => noticesOf(sql`detail->>'comment_id' = ${id}`);
  const sendJobsFor = (id: string) =>
    h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM jobs WHERE kind = 'send-notification' AND payload->>'notification_id' = ${id}`,
      ),
    );
  const summaries = async (person: Person) =>
    (await h.mailTo(person)).filter((m) => m.subject.startsWith("Your OfRecord summary"));
  /**
   * Runs the hourly job now, as its chain would at this hour: keyed by this hour, as the run the
   * hour before scheduled it, so the run's own schedule of the next hour is not taken by it.
   */
  const runDigests = async () => {
    const now = h.clock.now();
    const scope = {
      organizationId: h.organization.organizationId,
      actorId: h.people.admin.id,
      now: new Date(now.getTime() - 3_600_000),
    };
    await h.sql("admin", (tx) => sendDigests.enqueue(tx, scope, {}, { runAt: now }));
    await h.drain();
  };
  /** Moves the clock on to the next whole hour at which `zone` reads 08:xx. */
  const toEightIn = (zone: string) => {
    let t = nextDigestSlot(h.clock.now());
    while (clockIn(t, zone).hour !== 8) t = new Date(t.getTime() + 3_600_000);
    h.clock.set(new Date(t.getTime() + 60_000));
  };

  it("holds mentions, replies, and a raised ceiling for the summary by default, keeps followed cases' news for the inbox, and sends the rest at once", async () => {
    expect(await settings("reviewer")).toEqual({
      mentioned: "daily",
      replied: "daily",
      decided: "off",
      commented: "off",
      checks_ceiling_raised: "daily",
      view_matched: "off",
      always_at_once: [
        "assigned",
        "reassigned",
        "returned",
        "overdue",
        "reminder",
        "due_soon",
        "resent",
        "invited",
        "job_failed",
        "meeting_invited",
        "no_one_able",
        "export_ready",
        "delegated",
        "delegation_ended",
      ],
      time_zone: null,
      time_zone_chosen: false,
      summary_hour: 8,
    });
    const { commentId } = await mention("reviewer", "Held");
    const [held] = await aboutComment(commentId);
    expect(held).toMatchObject({ kind: "mentioned", held: true, sent_at: null, drop_reason: null });
    expect(await sendJobsFor(held?.id as string)).toEqual([]);
    h.clock.advance(10 * 60_000);
    await h.drain();
    expect(
      (await h.mailTo("reviewer")).filter((m) => m.text.includes("see the quote for Held")),
    ).toEqual([]);
  });

  it("stores a choice of each kind and the time zone, by its canonical name, as the caller's own", async () => {
    const after = await set("approver", {
      mentioned: "immediate",
      decided: "daily",
      time_zone: "europe/london",
    });
    expect(after).toMatchObject({
      mentioned: "immediate",
      replied: "daily",
      decided: "daily",
      commented: "off",
      time_zone: "Europe/London",
    });
    expect(await settings("approver")).toEqual(after);
    // Another person's settings are their own.
    expect((await settings("reviewer")).mentioned).toBe("daily");
    type Zone = { member: { time_zone: string | null; time_zone_chosen: boolean } };
    const zoneOf = async () => (await h.run<Zone>("whoami", "approver", {})).member;
    // Named without saying, as above, it was chosen (review R2-N1); reported by the browser, it is
    // not a choice; set on Profile, it is (review S6).
    expect(await zoneOf()).toEqual(
      expect.objectContaining({ time_zone: "Europe/London", time_zone_chosen: true }),
    );
    await set("approver", { time_zone: "Europe/London", time_zone_chosen: false });
    expect((await zoneOf()).time_zone_chosen).toBe(false);
    await set("approver", { time_zone: "Europe/London", time_zone_chosen: true });
    expect(await zoneOf()).toEqual(
      expect.objectContaining({ time_zone: "Europe/London", time_zone_chosen: true }),
    );
    expect((await settings("approver")).time_zone_chosen).toBe(true);
    await set("approver", { time_zone: "Europe/London", time_zone_chosen: false });
    expect((await zoneOf()).time_zone_chosen).toBe(false);
    // A zone named without saying was chosen, as a caller of 2026-10-11 names one (review R2-N1).
    await set("approver", { time_zone: "Europe/London" });
    expect((await zoneOf()).time_zone_chosen).toBe(true);
    const { commentId } = await mention("approver", "AtOnce");
    h.clock.advance(5 * 60_000);
    await h.drain();
    const [told] = await aboutComment(commentId);
    expect(told).toMatchObject({ held: false, drop_reason: null });
    expect(told?.sent_at).not.toBeNull();
    // A mention's email offers one-click unsubscribe and links the settings (wave 7, ET-7).
    const sent = (await h.mailTo("approver")).findLast((m) => m.text.includes("AtOnce"));
    expect(sent?.headers?.["List-Unsubscribe"]).toMatch(/^<http.*\/email\/unsubscribe\/[\w-]+>$/);
    expect(sent?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent?.text).toMatch(
      /Change what OfRecord emails you: http\S+%2Fsettings%2Fnotifications/,
    );
    await set("approver", { mentioned: "daily", decided: "off" });
  });

  it("refuses a kind always sent at once, and a time zone it does not know", async () => {
    const refusal = (input: Record<string, unknown>) =>
      failure(h.run("update-notification-preferences", "reviewer", input));
    const refused = await refusal({ assigned: "off" });
    expect(refused.code).toBe("invalid");
    expect(JSON.stringify(refused.details)).toContain("are always sent at once");
    const zone = await refusal({ time_zone: "Mars/Olympus" });
    expect(zone.code).toBe("invalid");
    expect(JSON.stringify(zone.details)).toContain("Choose a time zone such as Europe/London.");
    // Turned off, the kinds that may be still leave an assignment's notice to go at once.
    await set("reviewer", { mentioned: "off", replied: "off", checks_ceiling_raised: "off" });
    const before = (await h.mailTo("reviewer")).length;
    await h.submittedPurchase({ vendor: "Still asked" });
    await h.drain();
    const asked = (await h.mailTo("reviewer")).slice(before);
    expect(asked.some((m) => m.text.includes("is waiting on you."))).toBe(true);
    await set("reviewer", { mentioned: "daily", replied: "daily", checks_ceiling_raised: "daily" });
  });

  it("drops a notice of a kind turned off as it is recorded", async () => {
    await set("admin", { mentioned: "off" });
    const { commentId } = await mention("admin", "Off");
    const [notice] = await aboutComment(commentId);
    expect(notice).toMatchObject({ held: false, sent_at: null, drop_reason: "preference" });
    expect(await sendJobsFor(notice?.id as string)).toEqual([]);
    await set("admin", { mentioned: "daily" });
  });

  it("sends one summary at 08:00 where each person is, skipping a case they read, once a day", async () => {
    await set("reviewer", { time_zone: "Asia/Tokyo" });
    await set("approver", { time_zone: "America/New_York" });
    const first = await mention("reviewer", "Tokyo one");
    const read = await mention("reviewer", "Tokyo read");
    const theirs = await mention("approver", "New York");
    // The reviewer reads the second case's comments before the summary.
    await h.run("mark-case-read", "reviewer", {
      project_id: h.organization.projectId,
      case_id: read.caseId,
      read_through: h.clock.now().toISOString(),
    });
    const told = {
      reviewer: (await summaries("reviewer")).length,
      approver: (await summaries("approver")).length,
    };

    toEightIn("Asia/Tokyo");
    await runDigests();
    const [tokyo] = (await summaries("reviewer")).slice(told.reviewer);
    expect((await summaries("reviewer")).length).toBe(told.reviewer + 1);
    // The first test's mention waited for this summary too.
    expect(tokyo?.subject).toBe("Your OfRecord summary: 2 cases with new comments");
    expect(tokyo?.text).toContain("see the quote for Held.");
    expect(tokyo?.text).toContain(
      "Riley Requester mentioned you: @Rowan Reviewer, see the quote for Tokyo one.",
    );
    expect(tokyo?.text).not.toContain("Tokyo read");
    // Through sign-in, to the case and to My work; never an emailed link.
    expect(tokyo?.text).toContain(
      encodeURIComponent(`/cases/${first.caseId}?tab=history#comment-${first.commentId}`),
    );
    expect(tokyo?.text).toContain(encodeURIComponent("/work"));
    expect(tokyo?.text).not.toContain("/email/");
    expect((await aboutComment(first.commentId))[0]?.drop_reason).toBe("digested");
    expect((await aboutComment(read.commentId))[0]?.drop_reason).toBe("read");
    // New York is not at 08:00 yet: the approver's mention waits.
    expect((await summaries("approver")).length).toBe(told.approver);
    expect((await aboutComment(theirs.commentId))[0]).toMatchObject({
      held: true,
      drop_reason: null,
    });

    // A second run in the same hour sends nothing more; a mention since waits for tomorrow's.
    const since = await mention("reviewer", "Tokyo later");
    await runDigests();
    expect((await summaries("reviewer")).length).toBe(told.reviewer + 1);
    expect((await aboutComment(since.commentId))[0]).toMatchObject({
      held: true,
      drop_reason: null,
    });
    const day = clockIn(h.clock.now(), "Asia/Tokyo").day;
    const digests = await noticesOf(sql`kind = 'digest' AND actor_id = ${h.people.reviewer.id}`);
    expect(digests.map((d) => d.detail.day)).toEqual([day]);
    expect(digests[0]?.detail.notification_ids).toContain(
      (await aboutComment(first.commentId))[0]?.id,
    );

    toEightIn("America/New_York");
    await runDigests();
    const [newYork] = (await summaries("approver")).slice(told.approver);
    expect(newYork?.text).toContain("see the quote for New York.");
    expect((await summaries("approver")).length).toBe(told.approver + 1);
  });

  it("tells of decisions and comments on a followed case in the summary when the person chose it", async () => {
    await set("requester", { decided: "daily", commented: "daily", time_zone: "Europe/Paris" });
    const started = await h.purchaseToApproval({ vendor: "Summarized" });
    await h.run("create-comment", "reviewer", {
      case_id: started.case.id,
      body: "Legal is fine for Summarized.",
    });
    const held = await noticesOf(
      sql`case_id = ${started.case.id} AND actor_id = ${h.people.requester.id} AND kind IN ('decided', 'commented')`,
    );
    expect(held.map((n) => [n.kind, n.held, n.drop_reason])).toEqual([
      ["decided", true, null],
      ["decided", true, null],
      ["commented", true, null],
    ]);
    const before = (await summaries("requester")).length;
    toEightIn("Europe/Paris");
    await runDigests();
    const [summary] = (await summaries("requester")).slice(before);
    expect(summary?.subject).toContain("with new comments and decisions");
    expect(summary?.text).toContain(
      "Rowan Reviewer chose Approve on Budget review.\nRowan Reviewer chose Approve on Legal review.\nRowan Reviewer commented: Legal is fine for Summarized.",
    );
    // The case's link opens the first notice's place: the requirement decided.
    expect(summary?.text).toContain(
      encodeURIComponent(`/cases/${started.case.id}?requirement=budget`),
    );
    await set("requester", { decided: "off", commented: "off" });
  });

  it("tells of a subscribed view's new match in the summary when the person chose it", async () => {
    const view = await h.run<{ id: string }>("create-view", "admin", {
      project_id: h.organization.projectId,
      name: "Large purchases",
      definition: {
        sort: "updated",
        direction: "desc",
        group: "none",
        filter: { field: "attribute:amount", op: "more_than", value: 10000 },
      },
      is_shared: true,
    });
    await h.run("subscribe-view", "requester", {
      project_id: h.organization.projectId,
      view_id: view.id,
    });
    await set("requester", { view_matched: "daily", time_zone: "Europe/Paris" });
    const big = await h.startPurchase({ amount: "50000", vendor: "Matched" });
    await h.drain();
    const before = (await summaries("requester")).length;
    toEightIn("Europe/Paris");
    await runDigests();
    const [summary] = (await summaries("requester")).slice(before);
    expect(summary?.subject).toContain("with new view matches");
    expect(summary?.text).toContain("Now matches Large purchases.");
    expect(summary?.text).toContain(encodeURIComponent(`/cases/${big.case.id}`));
    await set("requester", { view_matched: "off" });
    await h.run("unsubscribe-view", "requester", {
      project_id: h.organization.projectId,
      view_id: view.id,
    });
  });

  it("keeps the hourly chain going, and starts it where none waits", async () => {
    const pending = () =>
      h.sql("admin", (tx) =>
        rows<{ key: string; run_at: Date }>(
          tx,
          sql`SELECT key, run_at FROM jobs WHERE kind = ${SEND_DIGESTS_JOB} AND completed_at IS NULL`,
        ),
      );
    // Each run scheduled the next hour's, keyed by its hour, so one waits for it.
    const next = nextDigestSlot(h.clock.now());
    const waiting = await pending();
    expect(waiting.map((j) => j.key)).toContain(`${SEND_DIGESTS_JOB}:${next.toISOString()}`);
    // One waits here, so maintenance starts none for this organization.
    await startDigests(h.deps, h.clock.now(), (e) => {
      throw e;
    });
    expect(await pending()).toHaveLength(waiting.length);
  });
});
