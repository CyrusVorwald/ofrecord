import { commentNotice, inboxReason, noticeLead } from "@ofrecord/engine";
import type { NotificationPreferences } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { JobKind } from "../jobs/kind.ts";
import type { Worker } from "../jobs/worker.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
} from "../testing/harness.ts";
import {
  clockIn,
  nextDigestSlot,
  SEND_DIGESTS_JOB,
  sendDigest,
  sendDigests,
  startDigests,
} from "./digest.ts";
import { createNotice } from "./index.ts";

const HOUR = 3_600_000;
/** The start of the hour `at` falls in. */
const hourOf = (at: Date) => new Date(Math.floor(at.getTime() / HOUR) * HOUR);

/** The summary job as it is, but failing every try for one Member. */
const failingFor = (actorId: string): JobKind => ({
  ...(sendDigest as JobKind),
  perform: undefined,
  async handler(ctx, job, worker) {
    if (job.payload.actor_id === actorId) throw new Error("The summary could not be built.");
    await (sendDigest as JobKind).handler?.(ctx, job, worker);
  },
});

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
  const adminScope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  /** Runs a slot's job now, the hour the clock is in unless another is named, as its chain would. */
  const runDigests = async (slot = hourOf(h.clock.now()), worker?: Worker) => {
    await h.sql("admin", (tx) =>
      sendDigests.enqueue(tx, adminScope(), { slot: slot.toISOString() }, { runAt: h.clock.now() }),
    );
    await h.drain(worker);
  };
  /** A person's latest summary job: its tries, and whether and how it ended. */
  const digestJobOf = async (person: Person) =>
    (
      await h.sql("admin", (tx) =>
        rows<{
          id: string;
          attempts: number;
          completed_at: Date | null;
          last_error: string | null;
        }>(
          tx,
          sql`SELECT id, attempts, completed_at, last_error FROM jobs
               WHERE kind = 'send-digest' AND payload->>'actor_id' = ${h.people[person].id}
               ORDER BY created_at DESC, id DESC LIMIT 1`,
        ),
      )
    )[0];
  /** Runs a job's next try now rather than after its backoff. */
  const retryNow = async (jobId: string, worker?: Worker) => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE jobs SET run_at = ${h.clock.now()} WHERE id = ${jobId} AND completed_at IS NULL`,
      ),
    );
    await h.drain(worker);
  };
  /** The audit entries of a job that ran out of tries, and the notices raised about it. */
  const failureOf = async (jobId: string) => ({
    audited: await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'job_failed' AND subject_id = ${jobId}`,
      ),
    ),
    notices: await noticesOf(sql`kind = 'job_failed' AND detail->>'job_id' = ${jobId}`),
  });
  /** A held mention of `person` whose comment cannot be read, so reading it fails each time. */
  const unreadableMention = async (person: Person, caseId: string) => {
    const [system] = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT system_actor_id AS id FROM organizations WHERE id = ${h.organization.organizationId}`,
      ),
    );
    return (await h.sql("system", (tx) =>
      createNotice(
        tx,
        { ...adminScope(), actorId: system?.id as string },
        {
          kind: "mentioned",
          key: `test:unreadable:${crypto.randomUUID()}`,
          actorId: h.people[person].id,
          projectId: h.organization.projectId,
          caseId,
          assignmentId: null,
          detail: { comment_id: "not-a-comment", by_actor_id: h.people.requester.id },
        },
      ),
    )) as string;
  };
  /** The runs of the hourly chain still waiting. */
  const waitingRuns = () =>
    h.sql("admin", (tx) =>
      rows<{ run_at: Date }>(
        tx,
        sql`SELECT run_at FROM jobs WHERE kind = ${SEND_DIGESTS_JOB} AND completed_at IS NULL`,
      ),
    );
  /** Moves the clock on to the next whole hour at which `zone` reads 08:xx. */
  const toEightIn = (zone: string) => {
    let t = nextDigestSlot(h.clock.now());
    while (clockIn(t, zone).hour !== 8) t = new Date(t.getTime() + 3_600_000);
    h.clock.set(new Date(t.getTime() + 60_000));
  };

  it("holds mentions, replies, and a raised ceiling for the summary by default, keeps followed cases' news for the inbox, and sends the rest at once", async () => {
    expect(await settings("reviewer")).toEqual({
      modes: {
        mentioned: "daily",
        replied: "daily",
        decided: "off",
        commented: "off",
        checks_ceiling_raised: "daily",
        view_matched: "off",
      },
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
        "import_done",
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

  it("a chosen time zone is told to its person; a device's report of an unchosen one is not", async () => {
    // A person of its own, so no later summary reads the zones set here.
    const zoner = await h.addMember("zoner", "Zoe Zoner");
    const zone = (input: Record<string, unknown>) =>
      h.run("update-notification-preferences", zoner, input);
    const [member] = await h.sql("system", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${zoner.actor.id}`),
    );
    const told = (session: { organizationId: string; actorId: string } | "system") => {
      const read = (tx: Tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT id FROM events WHERE type = 'preferences.changed' AND subject_id = ${member?.id ?? ""}`,
        );
      return session === "system" ? h.sql("system", read) : withSession(h.db, session, read);
    };
    const count = async () => (await told("system")).length;
    const start = await count();
    await zone({ time_zone: "Asia/Tokyo", time_zone_chosen: true });
    expect(await count()).toBe(start + 1);
    // The same zone again, in another spelling or named without saying, changes nothing.
    await zone({ time_zone: "asia/tokyo", time_zone_chosen: true });
    await zone({ time_zone: "Asia/Tokyo" });
    expect(await count()).toBe(start + 1);
    // Dropping the choice is told: times follow the device again.
    await zone({ time_zone: "Asia/Tokyo", time_zone_chosen: false });
    expect(await count()).toBe(start + 2);
    // A device's report while none is chosen changes nothing on screen, and is not told.
    await zone({ time_zone: "America/Chicago", time_zone_chosen: false });
    expect(await count()).toBe(start + 2);
    // The person reads it; another Member does not.
    expect(await told(zoner.session)).toHaveLength(start + 2);
    const other = { organizationId: h.organization.organizationId, actorId: h.people.approver.id };
    expect(await told(other)).toEqual([]);
  });

  it("stores a choice of each kind and the time zone, by its canonical name, as the caller's own", async () => {
    const after = await set("approver", {
      modes: { mentioned: "immediate", decided: "daily" },
      time_zone: "europe/london",
    });
    expect(after).toMatchObject({
      modes: { mentioned: "immediate", replied: "daily", decided: "daily", commented: "off" },
      time_zone: "Europe/London",
    });
    expect(await settings("approver")).toEqual(after);
    // Another person's settings are their own.
    expect((await settings("reviewer")).modes.mentioned).toBe("daily");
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
    await set("approver", { modes: { mentioned: "daily", decided: "off" } });
  });

  it("refuses an hourly run that names no slot, since the hour it runs in may be the next", async () => {
    await expect(
      h.sql("admin", (tx) => sendDigests.enqueue(tx, adminScope(), {} as never)),
    ).rejects.toThrow();
  });

  it("refuses a kind always sent at once, and a time zone it does not know", async () => {
    const refusal = (input: Record<string, unknown>) =>
      failure(h.run("update-notification-preferences", "reviewer", input));
    const refused = await refusal({ modes: { assigned: "off" } });
    expect(refused.code).toBe("invalid");
    expect(refused.details.issues).toEqual([
      expect.objectContaining({ path: ["modes", "assigned"] }),
    ]);
    const zone = await refusal({ time_zone: "Mars/Olympus" });
    expect(zone.code).toBe("invalid");
    expect(zone.details.issues).toEqual([expect.objectContaining({ path: ["time_zone"] })]);
    // Turned off, the kinds that may be still leave an assignment's notice to go at once.
    await set("reviewer", {
      modes: { mentioned: "off", replied: "off", checks_ceiling_raised: "off" },
    });
    const before = (await h.mailTo("reviewer")).length;
    await h.submittedPurchase({ vendor: "Still asked" });
    await h.drain();
    const asked = (await h.mailTo("reviewer")).slice(before);
    const [lead] = noticeLead("assigned", { requirement: "Budget review", caseNumber: 1 });
    expect(asked.some((m) => m.text.includes(lead as string))).toBe(true);
    await set("reviewer", {
      modes: { mentioned: "daily", replied: "daily", checks_ceiling_raised: "daily" },
    });
  });

  it("drops a notice of a kind turned off as it is recorded", async () => {
    await set("admin", { modes: { mentioned: "off" } });
    const { commentId } = await mention("admin", "Off");
    const [notice] = await aboutComment(commentId);
    expect(notice).toMatchObject({ held: false, sent_at: null, drop_reason: "preference" });
    expect(await sendJobsFor(notice?.id as string)).toEqual([]);
    await set("admin", { modes: { mentioned: "daily" } });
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
      commentNotice.summaryLine(
        "mentioned",
        "Riley Requester",
        "@Rowan Reviewer, see the quote for Tokyo one.",
      ),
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

    // The same slot run again (a retry after the first committed) sends nothing more: the day's
    // notice key is taken. A mention since waits for tomorrow's.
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
    await set("requester", {
      modes: { decided: "daily", commented: "daily" },
      time_zone: "Europe/Paris",
    });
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
      [
        inboxReason("decided", {
          by: "Rowan Reviewer",
          outcome: "Approve",
          requirement: "Budget review",
        }),
        inboxReason("decided", {
          by: "Rowan Reviewer",
          outcome: "Approve",
          requirement: "Legal review",
        }),
        commentNotice.summaryLine("commented", "Rowan Reviewer", "Legal is fine for Summarized."),
      ].join("\n"),
    );
    // The case's link opens the first notice's place: the requirement decided.
    expect(summary?.text).toContain(
      encodeURIComponent(`/cases/${started.case.id}?requirement=budget`),
    );
    await set("requester", { modes: { decided: "off", commented: "off" } });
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
    await set("requester", { modes: { view_matched: "daily" }, time_zone: "Europe/Paris" });
    const big = await h.startPurchase({ amount: "50000", vendor: "Matched" });
    await h.drain();
    const before = (await summaries("requester")).length;
    toEightIn("Europe/Paris");
    await runDigests();
    const [summary] = (await summaries("requester")).slice(before);
    expect(summary?.subject).toContain("with new view matches");
    expect(summary?.text).toContain(inboxReason("view_matched", { what: "Large purchases" }));
    expect(summary?.text).toContain(encodeURIComponent(`/cases/${big.case.id}`));
    await set("requester", { modes: { view_matched: "off" } });
    await h.run("unsubscribe-view", "requester", {
      project_id: h.organization.projectId,
      view_id: view.id,
    });
  });

  it("sends a slot's summaries though its run is claimed an hour late, and the chain catches up", async () => {
    await set("approver", { modes: { mentioned: "daily" }, time_zone: "Pacific/Auckland" });
    const late = await mention("approver", "Late slot");
    const before = (await summaries("approver")).length;
    toEightIn("Pacific/Auckland");
    const slot = hourOf(h.clock.now());
    // The worker was away: the run for Auckland's 08:00 is claimed at 09:05 there.
    h.clock.set(new Date(slot.getTime() + 65 * 60_000));
    await runDigests(slot);
    const [summary] = (await summaries("approver")).slice(before);
    expect(summary?.text).toContain("see the quote for Late slot.");
    expect((await aboutComment(late.commentId))[0]?.drop_reason).toBe("digested");
    // The next slot was already due, so it ran too; the one after it waits.
    const twoOn = new Date(slot.getTime() + 2 * HOUR);
    expect((await waitingRuns()).map((j) => j.run_at.getTime())).toContain(twoOn.getTime());
  });

  it("sends each Member's summary in its own job, so one that fails holds back no one else's, and its last failure is only audited", async () => {
    const failing = h.service.worker({
      id: `digest-${h.slug}`,
      kinds: { [sendDigest.name]: failingFor(h.people.admin.id) },
    });
    await set("reviewer", { modes: { mentioned: "daily" }, time_zone: "America/Sao_Paulo" });
    await set("admin", { modes: { mentioned: "daily" }, time_zone: "America/Sao_Paulo" });
    await mention("reviewer", "Still sent");
    const kept = await mention("admin", "Held back");
    const before = (await summaries("reviewer")).length;
    toEightIn("America/Sao_Paulo");
    const slot = hourOf(h.clock.now());
    await runDigests(slot, failing);
    expect((await summaries("reviewer")).slice(before)[0]?.text).toContain(
      "see the quote for Still sent.",
    );
    // The admin's own job failed and waits to be tried again; the next slot is still scheduled.
    const first = await digestJobOf("admin");
    expect(first).toMatchObject({ attempts: 1, completed_at: null });
    expect(first?.last_error).toContain("The summary could not be built.");
    expect((await waitingRuns()).map((j) => j.run_at.getTime())).toContain(slot.getTime() + HOUR);
    // Its third try fails too: the job ends, the failure is audited once, and no one is mailed of it.
    await retryNow(first?.id as string, failing);
    await retryNow(first?.id as string, failing);
    const last = await digestJobOf("admin");
    expect(last?.id).toBe(first?.id);
    expect(last?.attempts).toBe(3);
    expect(last?.completed_at).toBeTruthy();
    const { audited, notices } = await failureOf(first?.id as string);
    expect(audited).toHaveLength(1);
    expect(notices).toEqual([]);
    // What it would have told of is still held, for the next day's.
    expect((await aboutComment(kept.commentId))[0]).toMatchObject({
      held: true,
      sent_at: null,
      drop_reason: null,
    });
    await set("admin", { time_zone: "UTC" });
    await set("reviewer", { time_zone: "UTC" });
  });

  it("leaves out a held notice it cannot read on a summary's last try, sends the rest, and keeps it held", async () => {
    await set("approver", { modes: { mentioned: "daily" }, time_zone: "America/Sao_Paulo" });
    const readable = await mention("approver", "Readable");
    const unreadable = await unreadableMention("approver", readable.caseId);
    const before = (await summaries("approver")).length;
    toEightIn("America/Sao_Paulo");
    const warned: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((line: string) => {
      warned.push(line);
    });
    try {
      await runDigests();
      // A try before the last fails, so a failure that passes clears on the next.
      const first = await digestJobOf("approver");
      expect(first).toMatchObject({ attempts: 1, completed_at: null });
      expect(await summaries("approver")).toHaveLength(before);
      await retryNow(first?.id as string);
      await retryNow(first?.id as string);
      const last = await digestJobOf("approver");
      expect(last).toMatchObject({ id: first?.id, attempts: 3 });
      expect(last?.completed_at).toBeTruthy();
      expect(await failureOf(first?.id as string)).toEqual({ audited: [], notices: [] });
    } finally {
      warn.mockRestore();
    }
    const sent = (await summaries("approver")).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("see the quote for Readable.");
    expect((await aboutComment(readable.commentId))[0]?.drop_reason).toBe("digested");
    expect((await noticesOf(sql`id = ${unreadable}`))[0]).toMatchObject({
      held: true,
      sent_at: null,
      drop_reason: null,
    });
    expect(
      warned.filter((l) => l.includes("digest.notice_unreadable") && l.includes(unreadable)),
    ).toHaveLength(1);
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE notifications SET dropped_at = ${h.clock.now()}, drop_reason = 'closed' WHERE id = ${unreadable}`,
      ),
    );
    await set("approver", { time_zone: "UTC" });
  });

  it("sends one summary when the chain catches up over two of a person's days after an outage", async () => {
    await set("reviewer", { modes: { mentioned: "daily" }, time_zone: "Asia/Tokyo" });
    await h.drain();
    const missed = await mention("reviewer", "Outage");
    const before = (await summaries("reviewer")).length;
    // The worker is away past two of Tokyo's 08:00s; the waiting run is claimed after both.
    toEightIn("Asia/Tokyo");
    h.clock.set(new Date(h.clock.now().getTime() + 26 * HOUR));
    await h.drain();
    const sent = (await summaries("reviewer")).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain("see the quote for Outage.");
    expect((await aboutComment(missed.commentId))[0]?.drop_reason).toBe("digested");
    await set("reviewer", { time_zone: "UTC" });
  });

  it("says once when a person's stored time zone is one this runtime does not know", async () => {
    await h.sql("approver", (tx) =>
      tx.execute(
        sql`UPDATE members SET time_zone = 'Mars/Olympus' WHERE actor_id = ${h.people.approver.id}`,
      ),
    );
    await mention("approver", "Unknown zone");
    const warned: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((line: string) => {
      warned.push(line);
    });
    try {
      await runDigests();
      await runDigests(new Date(hourOf(h.clock.now()).getTime() + HOUR));
    } finally {
      warn.mockRestore();
    }
    expect(warned.filter((l) => l.includes("digest.zone_unknown"))).toEqual([
      JSON.stringify({
        event: "digest.zone_unknown",
        zone: "Mars/Olympus",
        message:
          "This runtime does not know a member's time zone, so their summary is timed in UTC.",
      }),
    ]);
    await set("approver", { time_zone: "UTC" });
  });

  it("keeps the hourly chain going, and starts it where none waits", async () => {
    // Each run scheduled the next slot's, so exactly one waits for the coming hour.
    const next = nextDigestSlot(h.clock.now());
    const waiting = await waitingRuns();
    expect(waiting.filter((j) => j.run_at.getTime() === next.getTime())).toHaveLength(1);
    // One waits here, so maintenance starts none for this organization.
    await startDigests(h.deps, h.clock.now(), (e) => {
      throw e;
    });
    expect(await waitingRuns()).toHaveLength(waiting.length);
    // A chain broken as a run out of tries breaks it starts again at the hour now is in, so whoever's
    // 08:00 hour this is has their summary late rather than a day late.
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE jobs SET completed_at = ${h.clock.now()}, last_error = 'Broken for the test.'
             WHERE kind = ${SEND_DIGESTS_JOB} AND completed_at IS NULL`,
      ),
    );
    await startDigests(h.deps, h.clock.now(), (e) => {
      throw e;
    });
    expect((await waitingRuns()).map((j) => j.run_at.getTime())).toEqual([
      hourOf(h.clock.now()).getTime(),
    ]);
    await h.drain();
    expect((await waitingRuns()).map((j) => j.run_at.getTime())).toEqual([next.getTime()]);
  });
});
