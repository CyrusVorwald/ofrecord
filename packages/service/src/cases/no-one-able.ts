import { noOneCanAct, permissions } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OutboundEvent } from "../events.ts";
import { createNotices, noticeKey } from "../notifications/index.ts";
import { holdersOf } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { causesOf, type StoredCause } from "./no-one.ts";

/**
 * "No one can act" (wave 7, CL-1), the engine's one verdict: each Case Requirement keeps since when
 * the evaluation reads it as pending and asking no one (`noOneCanAct`), written wherever the
 * evaluation is, after a command and in a projection repair, which a Role grant or a Member change
 * runs for every open Case it touches. Each change is a `case.requirement_no_one_able` event, which a
 * read as of an instant follows, and each time one starts, whoever manages assignments in its
 * Project is told once, at once. The case list's mark, filter, View and count, the Requirements
 * list, and that notice read it, never a second opinion of their own.
 */
export async function writeNoOneAble(
  ctx: { tx: Tx; emit: (events: OutboundEvent[]) => void },
  scope: Scope,
  input: { caseId: string; projectId: string; evaluation: Evaluation; at: Date },
): Promise<void> {
  const stuck = input.evaluation.requirements.filter(noOneCanAct).map((r) => r.id);
  const causes = await causesOf(ctx.tx, input.caseId, input.evaluation, stuck);
  const verdicts = input.evaluation.requirements.map((r) => ({
    requirement_id: r.id,
    no_one_able: causes.has(r.id),
    cause: causes.get(r.id) ?? null,
  }));
  if (verdicts.length === 0) return;
  // Each row whose verdict or cause moved, and whether no one could act on it before.
  const changed = await rows<{
    id: string;
    requirement_id: string;
    since: Date | null;
    cause: StoredCause | null;
    was: boolean;
  }>(
    ctx.tx,
    sql`WITH old AS (SELECT id, no_one_able_since IS NOT NULL AS was FROM case_requirements WHERE case_id = ${input.caseId})
        UPDATE case_requirements cr
           SET no_one_able_since = CASE WHEN v.no_one_able THEN COALESCE(cr.no_one_able_since, ${input.at}) ELSE NULL END,
               no_one_able_cause = CASE WHEN v.no_one_able THEN v.cause END
          FROM jsonb_to_recordset(${jsonb(verdicts)}) AS v(requirement_id text, no_one_able boolean, cause jsonb), old
         WHERE cr.case_id = ${input.caseId} AND cr.requirement_id = v.requirement_id AND old.id = cr.id
           AND (old.was IS DISTINCT FROM v.no_one_able OR cr.no_one_able_cause IS DISTINCT FROM v.cause)
     RETURNING cr.id, cr.requirement_id, cr.no_one_able_since AS since, cr.no_one_able_cause AS cause, old.was`,
  );
  if (changed.length === 0) return;
  ctx.emit(
    changed.map((c) => ({
      type: "case.requirement_no_one_able" as const,
      subjectId: c.id,
      projectId: input.projectId,
      caseId: input.caseId,
      at: input.at,
      payload: {
        case_id: input.caseId,
        requirement_id: c.requirement_id,
        no_one_able: c.since !== null,
        cause: c.cause,
      },
    })),
  );
  const started = changed.filter(
    (c): c is (typeof changed)[number] & { since: Date } => c.since !== null && !c.was,
  );
  if (started.length) await tellManagers(ctx.tx, scope, input, started);
}

/**
 * One `no_one_able` notice to each active, enabled Member who manages assignments in the Project,
 * for each requirement no one can act on from now: keyed by the requirement and when that began, so
 * a manager hears once of it however many of its assignments ask no one, and again only if it is
 * fixed and later stops again. The send job reads the cause, and drops it once someone can act.
 */
async function tellManagers(
  tx: Tx,
  scope: Scope,
  input: { caseId: string; projectId: string; evaluation: Evaluation },
  started: { id: string; requirement_id: string; since: Date }[],
): Promise<void> {
  // The active Members who manage the Project's assignments, by id; a Member's Actor is never
  // disabled, since a Member's own status says whether they are active.
  const managers = await holdersOf(tx, permissions.manageAssignments, sql`= ${input.projectId}`);
  if (managers.length === 0) return;
  const notices = started.flatMap((c) => {
    const name = input.evaluation.requirements.find((r) => r.id === c.requirement_id)?.name;
    return managers.map((actorId) => ({
      kind: "no_one_able" as const,
      key: noticeKey.noOneAble(c.id, c.since, actorId),
      actorId,
      projectId: input.projectId,
      caseId: input.caseId,
      assignmentId: null,
      detail: { requirement_id: c.requirement_id, requirement_name: name },
    }));
  });
  await createNotices(tx, scope, notices);
}
