import { caseStateChange } from "@ofrecord/engine";
import { type CaseViewDefinition, readViewDefinition } from "@ofrecord/schemas";
import { allOf, type QueryFilter } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { caseReaders } from "../cases/eligibility.ts";
import { isServiceError } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { PRIORITY } from "../jobs/queue.ts";
import { createNotices, noticeKey } from "../notifications/index.ts";
import { type QueryKnown, queryCatalog, queryWhere, queryZone } from "../query/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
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

/** The filter a View's list keeps: its Process and its tree, of a definition already read. */
export const viewFilter = (view: {
  process_id: string | null;
  definition: Pick<CaseViewDefinition, "filter">;
}): QueryFilter =>
  allOf(
    ...(view.process_id
      ? [{ field: "process", op: "any_of" as const, value: [view.process_id] }]
      : []),
    view.definition.filter,
  );

/** The filter of a stored View, its definition read by the schema version it was stored under. */
const storedViewFilter = (view: {
  process_id: string | null;
  definition: unknown;
  definition_schema_version: number;
}): QueryFilter =>
  viewFilter({
    process_id: view.process_id,
    definition: readViewDefinition(view.definition_schema_version, view.definition),
  });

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

/** Of the Cases `caseIds`, those meeting `filter` as of `at`, judged for `me`. */
async function meetingAt(
  ctx: OperationContext,
  input: { projectId: string; filter: QueryFilter; me: string; known: QueryKnown },
  caseIds: string[],
  at: Date,
): Promise<Set<string>> {
  if (caseIds.length === 0) return new Set();
  const { where } = await queryWhere(ctx, {
    subject: "cases",
    place: { projectId: input.projectId },
    filters: [{ filter: input.filter, path: [] }],
    asOf: at,
    me: input.me,
    known: input.known,
  });
  const found = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT c.id FROM cases c WHERE c.id = ANY(${uuidArray(caseIds)}) AND ${where}`,
  );
  return new Set(found.map((c) => c.id));
}

/**
 * Of the Cases, those meeting the filter at `at`, and of those, the ones that did at `just`
 * before; null where it cannot be judged. One statement for each instant, whatever the number of
 * Cases.
 */
async function meetingThenAndNow(
  ctx: OperationContext,
  of: { projectId: string; filter: QueryFilter; me: string; known: QueryKnown },
  caseIds: string[],
  at: Date,
  just: Date,
) {
  try {
    const now = await meetingAt(ctx, of, caseIds, at);
    return { now, before: await meetingAt(ctx, of, [...now], just) };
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

/** The Cases a change names: its own, and those of the Records it changed. */
async function changedCases(ctx: OperationContext, caseIds: string[], recordIds: string[]) {
  return rows<{ id: string; project_id: string }>(
    ctx.tx,
    sql`SELECT id, project_id FROM cases
         WHERE id = ANY(${uuidArray(caseIds)}) OR record_id = ANY(${uuidArray(recordIds)})
         ORDER BY id`,
  );
}

/** Who may read each Case: the subscribers a change to it may tell. */
async function readersOf(ctx: OperationContext, caseIds: string[]) {
  const readers = new Map<string, Set<string>>();
  for (const id of caseIds) {
    const found = await rows<{ actor_id: string }>(
      ctx.tx,
      sql`SELECT r.actor_id FROM ${caseReaders(id)}`,
    );
    readers.set(id, new Set(found.map((r) => r.actor_id)));
  }
  return readers;
}

/**
 * Judges the changed Cases of one Project against each of its subscriptions, telling each newly
 * matched reader: the subscriptions, the catalog and the zone read once, and each subscription's
 * filter run once for every Case at the change and once just before it.
 */
async function judgeProject(ctx: OperationContext, projectId: string, caseIds: string[], at: Date) {
  const subscribed = await rows<Subscribed>(
    ctx.tx,
    sql`SELECT s.actor_id, s.status_changes, v.id AS view_id, v.name, v.process_id, v.definition, v.definition_schema_version
          FROM view_subscriptions s JOIN views v ON v.id = s.view_id
         WHERE s.project_id = ${projectId} AND v.target = 'cases'
           AND (v.is_shared OR v.owner_actor_id = s.actor_id)
         ORDER BY v.id, s.actor_id`,
  );
  if (subscribed.length === 0) return;
  const readers = await readersOf(ctx, caseIds);
  const known = {
    catalog: await queryCatalog(ctx, { projectId }),
    timeZone: await queryZone(ctx),
  };
  const just = new Date(at.getTime() - 1);
  for (const s of subscribed) {
    const read = caseIds.filter((id) => readers.get(id)?.has(s.actor_id));
    const of = { projectId, filter: storedViewFilter(s), me: s.actor_id, known };
    // A View changed since to a filter no instant reads, or one no longer valid, tells no one.
    const met = await meetingThenAndNow(ctx, of, read, at, just);
    if (!met) continue;
    for (const caseId of read.filter((id) => met.now.has(id))) {
      const told = await heard(ctx, s, caseId, met.before.has(caseId), at);
      if (told) await tell(ctx, s, { id: caseId, project_id: projectId }, at, told.status);
    }
  }
}

/** What a subscriber hears of a Case that meets the filter now: newly matching, a state change, or nothing. */
async function heard(
  ctx: OperationContext,
  s: Subscribed,
  caseId: string,
  metBefore: boolean,
  at: Date,
): Promise<{ status: string | null } | null> {
  if (!metBefore) return { status: null };
  if (!s.status_changes) return null;
  const status = await stateChangeAt(ctx, caseId, at);
  return status ? { status } : null;
}

/** The subscriber's one `view_matched` notice of the change. */
async function tell(
  ctx: OperationContext,
  s: Subscribed,
  c: { id: string; project_id: string },
  at: Date,
  status: string | null,
) {
  await createNotices(ctx.tx, scopeOf(ctx), [
    {
      kind: "view_matched",
      key: noticeKey.viewMatched(s.view_id, c.id, at, s.actor_id),
      actorId: s.actor_id,
      projectId: c.project_id,
      caseId: c.id,
      assignmentId: null,
      detail: {
        view_id: s.view_id,
        what: s.name,
        matched_at: at.toISOString(),
        ...(status ? { status } : {}),
      },
    },
  ]);
}

export const judgeSubscriptions = defineJobKind({
  name: JUDGE_SUBSCRIPTIONS_JOB,
  failure: null,
  quiet: "A judgement that fails is audited, and the next change to the case judges it again.",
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
    const byProject = new Map<string, string[]>();
    for (const c of cases)
      byProject.set(c.project_id, [...(byProject.get(c.project_id) ?? []), c.id]);
    for (const [projectId, ids] of byProject) await judgeProject(ctx, projectId, ids, at);
  },
});
