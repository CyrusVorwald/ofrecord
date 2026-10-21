import { caseStateChange } from "@ofrecord/engine";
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
  status_changes: boolean;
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

/**
 * Whether the Case meets the filter at `at`, and whether it did at `just` before; null where it
 * cannot be judged.
 */
async function meetsThenAndNow(
  ctx: OperationContext,
  of: { caseId: string; projectId: string; filter: QueryFilter; me: string },
  at: Date,
  just: Date,
) {
  try {
    const now = await meetsAt(ctx, { ...of, at });
    return { now, before: now ? await meetsAt(ctx, { ...of, at: just }) : false };
  } catch (error) {
    if (isServiceError(error, "invalid")) return null;
    throw error;
  }
}

/** How the Case's state changed at `at` (ended, as which, or reopened), or null when it did not. */
async function stateChangeAt(ctx: OperationContext, caseId: string, at: Date) {
  const found = await rows<{ change: { kind: string; state?: string } }>(
    ctx.tx,
    sql`SELECT c AS change FROM case_history h, jsonb_array_elements(h.detail->'changes') c
         WHERE h.case_id = ${caseId} AND h.occurred_at = ${at}
           AND c->>'kind' IN ('ended', 'case_reopened')
         ORDER BY h.sequence DESC LIMIT 1`,
  );
  const change = found[0]?.change;
  return change ? caseStateChange(change) : null;
}

/** What a subscriber hears of a change: the Case newly matching, its state changing, or nothing. */
async function heard(
  ctx: OperationContext,
  s: Subscribed,
  c: { id: string; project_id: string },
  at: Date,
): Promise<{ status: string | null } | null> {
  const of = { caseId: c.id, projectId: c.project_id, filter: viewFilter(s), me: s.actor_id };
  // A View changed since to a filter no instant reads, or one no longer valid, tells no one.
  const met = await meetsThenAndNow(ctx, of, at, new Date(at.getTime() - 1));
  if (!met?.now) return null;
  if (!met.before) return { status: null };
  if (!s.status_changes) return null;
  const status = await stateChangeAt(ctx, c.id, at);
  return status ? { status } : null;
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
    sql`SELECT s.actor_id, s.status_changes, v.id AS view_id, v.name, v.process_id, v.definition, v.definition_schema_version
          FROM view_subscriptions s JOIN views v ON v.id = s.view_id
         WHERE s.project_id = ${c.project_id} AND v.target = 'cases'
           AND (v.is_shared OR v.owner_actor_id = s.actor_id)
           AND s.actor_id IN (SELECT r.actor_id FROM ${caseReaders(c.id)})
         ORDER BY v.id, s.actor_id`,
  );
  for (const s of subscribed) {
    const told = await heard(ctx, s, c, at);
    if (!told) continue;
    await createNotices(ctx.tx, scopeOf(ctx), [
      {
        kind: "view_matched",
        key: noticeKey.of("view_matched", `${s.view_id}:${c.id}:${at.toISOString()}`, s.actor_id),
        actorId: s.actor_id,
        projectId: c.project_id,
        caseId: c.id,
        assignmentId: null,
        detail: {
          view_id: s.view_id,
          what: s.name,
          matched_at: at.toISOString(),
          ...(told.status ? { status: told.status } : {}),
        },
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
