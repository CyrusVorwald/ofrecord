import { readdirSync } from "node:fs";
import { join } from "node:path";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUDIT_PACKAGE_JOB } from "../../audit-package/job.ts";
import { CHAT_DECIDE_JOB, CHAT_POST_JOB, CHAT_SYNC_JOB } from "../../chat/queue.ts";
import { decideChecks } from "../../checks/decide.ts";
import { versionChecks } from "../../checks/upload-job.ts";
import { SOURCE_CHECK_JOB } from "../../documents/source-check.ts";
import { countDiscard } from "../../drafts/operations.ts";
import { resurfaceInbox } from "../../inbox/index.ts";
import { selfReminder } from "../../inbox/remind-me.ts";
import {
  CHECK_NOTICE_OPENED_JOB,
  RECORD_DELIVERY_FAILURE_JOB,
} from "../../notifications/delivery-queue.ts";
import { SEND_DIGESTS_JOB, sendDigest } from "../../notifications/digest.ts";
import { RAISED_REQUIREMENT_PREFIX, SEND_NOTIFICATION_JOB } from "../../notifications/index.ts";
import { rows } from "../../session/index.ts";
import { lockTx } from "../../sql.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../../testing/harness.ts";
import { JUDGE_SUBSCRIPTIONS_JOB } from "../../views/judge-queue.ts";
import { DELIVER_JOB } from "../../webhooks/deliveries.ts";
import { DISPATCH_JOB } from "../../webhooks/dispatch-queue.ts";
import { RECORD_JOB_FAILURE_JOB } from "../record-failure.ts";
import { createWorker } from "../worker.ts";
import { deadline } from "./deadline.ts";
import { jobKinds, kindsByName } from "./index.ts";
import { reminder } from "./reminder.ts";

/** The names of the kinds the service's sources declare: each `defineJobKind` result they export. */
async function declaredKinds(): Promise<Set<string>> {
  const src = join(import.meta.dirname, "../..");
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.startsWith("testing"),
  );
  const declared = new Set<string>();
  for (const file of files) {
    const exports: Record<string, { name?: string; enqueue?: unknown } | null> = await import(
      join(src, file)
    );
    for (const value of Object.values(exports)) {
      if (value?.enqueue && value.name) declared.add(value.name);
    }
  }
  return declared;
}

describe("job kinds", () => {
  it("say what they were for, so a failure is raised, except sending a notice, recording a failure or a notice's, checking a file, a requirement, or a link's opening, ending a snooze, the hourly summaries, renewing a link, the approval card's jobs, a webhook's, a discard's count, and a subscription's judging", () => {
    // A failure to record a notice's failure is audited, never raised: raising it would mail again.
    const quiet = [
      SEND_NOTIFICATION_JOB,
      RECORD_DELIVERY_FAILURE_JOB,
      CHECK_NOTICE_OPENED_JOB,
      resurfaceInbox.name,
      // A reminder a person set is theirs alone, as a snooze is; its failure would be one more
      // notice to them about their own reminder (wave 7, IW-7).
      selfReminder.name,
      SEND_DIGESTS_JOB,
      // One person's summary that fails leaves their notices held for the next day's, as the hourly
      // run's own failure does; telling an admin by mail would be mail about mail (quality D-5).
      sendDigest.name,
      RECORD_JOB_FAILURE_JOB,
      versionChecks.name,
      decideChecks.name,
      // A press's own copy says OfRecord could not record it; a card is sent beside its email.
      CHAT_DECIDE_JOB,
      CHAT_POST_JOB,
      CHAT_SYNC_JOB,
      // A delivery logs each try and tells the webhook's owner after three days (ADR 0014); the
      // dispatch is queued again by the next event, and leaves each cursor where it stopped.
      DELIVER_JOB,
      DISPATCH_JOB,
      // A discard's count is process health's bookkeeping, tried five times; raising its failure
      // would ask a person to act on a count (eow-c C8).
      countDiscard.name,
      // A judgement that fails is audited; the next change to the case judges it again (wave 6).
      JUDGE_SUBSCRIPTIONS_JOB,
      // A Graph subscription that cannot be made or renewed loses nothing: the transcript is still
      // asked for every quarter hour (wave 6, slice C).
      "teams-subscribe",
      "teams-subscription-renew",
      // A brief that cannot be made loses nothing: the person drafts it from the Brief tab (wave 6, E).
      "case-brief-after-transcript",
      // A renewal that fails loses nothing: the link still works until it expires, and the page
      // it opens offers a new one (wave 7, ET-8).
      "renew-expiring-link",
    ];
    for (const [name, kind] of Object.entries(jobKinds)) {
      expect(typeof kind.failure === "function", name).toBe(!quiet.includes(name));
    }
  });

  it("refuse a kind name given twice, as the registry refuses an operation's", () => {
    expect(() => kindsByName([deadline, reminder, deadline])).toThrow(
      "Job kind deadline is registered twice.",
    );
  });

  it("register every kind the service declares, and recording a failure only in the worker", async () => {
    const declared = await declaredKinds();
    expect(declared.size).toBeGreaterThanOrEqual(8);
    expect(declared).toContain(SOURCE_CHECK_JOB);
    expect(declared).toContain(AUDIT_PACKAGE_JOB);
    // Every worker knows recording a failure without being told, so the list leaves it out.
    expect(RECORD_JOB_FAILURE_JOB in jobKinds).toBe(false);
    expect([...declared].filter((k) => !(k in jobKinds) && k !== RECORD_JOB_FAILURE_JOB)).toEqual(
      [],
    );
  });
});

describe.skipIf(!hasDatabase())("a job that runs out of attempts", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("records the failure on its own subject before it is raised, once", async () => {
    const order: string[] = [];
    const worker = createWorker({
      ...h.deps,
      id: `on-failed-${h.slug}`,
      kinds: {
        "test-on-failed": {
          maxAttempts: 1,
          leaseSeconds: 60,
          async handler() {
            throw new Error("always fails");
          },
          async onFailed(_ctx, job, error) {
            order.push(`onFailed:${job.kind}:${error}`);
          },
          async failure() {
            order.push("failure");
            return null;
          },
        },
      },
    });
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${h.organization.organizationId}, 'test-on-failed', '{}'::jsonb, ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    await h.drain(worker);
    expect(order).toEqual(["onFailed:test-on-failed:always fails", "failure"]);
  });

  it("raises a failure on its case while a command holds the case and waits for the events lock, without a deadlock", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Locks" })).case.id;
    const worker = createWorker({
      ...h.deps,
      id: `deadlock-${h.slug}`,
      kinds: {
        "test-raises": {
          maxAttempts: 1,
          leaseSeconds: 60,
          async handler() {
            throw new Error("always fails");
          },
          // Its subject records the failure with an event, as a Version that failed does.
          async onFailed(ctx, job) {
            ctx.emit([
              { type: "document_version.failed", subjectId: job.id, projectId: null, payload: {} },
            ]);
          },
          async failure() {
            return { title: "Locks failed", what: "test the locks", caseId };
          },
        },
      },
    });
    const jobId = uuidv7();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id)
            VALUES (${jobId}, ${h.organization.organizationId}, 'test-raises', '{}'::jsonb, ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    expect(await worker.runOnce()).toBe(1);
    // A command's transaction: it holds the Case, and its events wait for the follow-up's.
    let followUp: Promise<number> = Promise.resolve(0);
    await h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT id FROM cases WHERE id = ${caseId} FOR UPDATE`);
      followUp = worker.runOnce();
      await untilWaiting(h, sql`wait_event_type = 'Lock'`);
      await lockTx(tx, "events", h.organization.organizationId);
    });
    expect(await followUp).toBe(1);
    const raised = await h.sql("admin", (tx) =>
      rows<{ requirement_id: string }>(
        tx,
        sql`SELECT requirement_id FROM case_requirements WHERE case_id = ${caseId}
             AND requirement_id = ${`${RAISED_REQUIREMENT_PREFIX}${jobId}`}`,
      ),
    );
    expect(raised).toHaveLength(1);
    const recorded = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT id FROM events WHERE subject_id = ${jobId} AND type = 'document_version.failed'`,
      ),
    );
    expect(recorded).toHaveLength(1);
  });
});
