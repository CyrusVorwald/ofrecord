import { readViewDefinition } from "@ofrecord/schemas";
import { allOf, type QueryFilter } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { caseReaders } from "../cases/eligibility.ts";
import { isServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { PRIORITY } from "../jobs/queue.ts";
import { createNotices, noticeKey } from "../notifications/index.ts";
import { queryWhere } from "../query/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { JUDGE_SUBSCRIPTIONS_JOB } from "./judge-queue.ts";

/**
 * Judges each change against the subscriptions to Views (wave 6; docs/api-surface.md,
 * Collaboration), as Linear's "issue added to view" notification: a Case newly matches a View when
 * its filter holds at the instant of the change and did not just before it, both read as of
 * those instants, so a change that leaves a matching Case matching tells no one, and a job that
 * runs late judges the change as it was. Each subscriber who can read the Case, judged with their
 * own `me`, gets one `view_matched` notice through the existing notices, which their Inbox shows.
 */

/** The filter a View's list keeps: its Process and its tree. */
export const viewFilter = (view: {
  process_id: string | null;
  definition: unknown;
  definition_schema_version: number;
}): QueryFilter => {
  const definition = readViewDefinition(view.definition_schema_version, view.definition);
  return allOf(
    ...(view.process_id
      ? [{ field: "process", op: "any_of" as const, value: [view.process_id] }]
      : []),
    definition.filter,
  );
};

/** A subscription and its View, as the System reads them. */
interface Subscribed {
  actor_id: string;
  view_id: string;
  name: string;
  process_id: string | null;
  definition: unknown;
  definition_schema_version: number;
}

/** Whether Case `caseId` meets `filter` as of `at`, judged for `me`. */
async function meetsAt(
  ctx: OperationContext,
  input: { caseId: string; projectId: string; filter: QueryFilter; at: Date; me: string },
) {
  const { where } = await queryWhere(ctx, {
    subject: "cases",
    place: { projectId: input.projectId },
    filters: [{ filter: input.filter, path: [] }],
    asOf: input.at,
    me: input.me,
  });
  const found = await one(
    ctx.tx,
    sql`SELECT 1 FROM cases c WHERE c.id = ${input.caseId} AND ${where}`,
  );
  return found !== undefined;
}

/** Whether the Case meets the filter at `at` and did not at `just`, false where it cannot be judged. */
async function newlyMeets(
  ctx: OperationContext,
  of: { caseId: string; projectId: string; filter: QueryFilter; me: string },
  at: Date,
  just: Date,
) {
  try {
    return (await meetsAt(ctx, { ...of, at })) && !(await meetsAt(ctx, { ...of, at: just }));
  } catch (error) {
    if (isServiceError(error, "invalid")) return false;
    throw error;
  }
}

/** The Cases a change names: its own, and those of the Records it changed. */
async function changedCases(ctx: OperationContext, caseIds: string[], recordIds: string[]) {
  return rows<{ id: string; project_id: string }>(
    ctx.tx,
    sql`SELECT id, project_id FROM cases
         WHERE id = ANY(${uuidArray(caseIds)}) OR record_id = ANY(${uuidArray(recordIds)})
         ORDER BY id`,
  );
}

/** Judges one Case against every subscription of its Project, telling each newly matched reader. */
async function judgeCase(ctx: OperationContext, c: { id: string; project_id: string }, at: Date) {
  const subscribed = await rows<Subscribed>(
    ctx.tx,
    sql`SELECT s.actor_id, v.id AS view_id, v.name, v.process_id, v.definition, v.definition_schema_version
          FROM view_subscriptions s JOIN views v ON v.id = s.view_id
         WHERE s.project_id = ${c.project_id} AND v.target = 'cases'
           AND (v.is_shared OR v.owner_actor_id = s.actor_id)
           AND s.actor_id IN (SELECT r.actor_id FROM ${caseReaders(c.id)})
         ORDER BY v.id, s.actor_id`,
  );
  const just = new Date(at.getTime() - 1);
  for (const s of subscribed) {
    const filter = viewFilter(s);
    const of = { caseId: c.id, projectId: c.project_id, filter, me: s.actor_id };
    // A View changed since to a filter no instant reads, or one no longer valid, tells no one.
    const newly = await newlyMeets(ctx, of, at, just);
    if (!newly) continue;
    await createNotices(ctx.tx, scopeOf(ctx), [
      {
        kind: "view_matched",
        key: noticeKey.of("view_matched", `${s.view_id}:${c.id}:${at.toISOString()}`, s.actor_id),
        actorId: s.actor_id,
        projectId: c.project_id,
        caseId: c.id,
        assignmentId: null,
        detail: { view_id: s.view_id, what: s.name, matched_at: at.toISOString() },
      },
    ]);
  }
}

export const judgeSubscriptions = defineJobKind({
  name: JUDGE_SUBSCRIPTIONS_JOB,
  payload: z.object({
    case_ids: z.array(z.string()),
    record_ids: z.array(z.string()),
    at: z.string(),
  }),
  priority: PRIORITY.background,
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    const at = new Date(job.payload.at);
    const cases = await changedCases(ctx, job.payload.case_ids, job.payload.record_ids);
    for (const c of cases) await judgeCase(ctx, c, at);
  },
});
