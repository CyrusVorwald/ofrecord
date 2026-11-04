import { noOneAbleCause } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { roleHeld, roleReaches } from "./eligibility.ts";
import { starterOf } from "./starter.ts";

/**
 * Why no one can act on a requirement, as stored beside the verdict (wave 7, CL-1) and carried in
 * its `case.requirement_no_one_able` event: a Party with no one invited, in the evaluation's own
 * sentence; else what was read of the Role its open pool waits on: no one holds it, only the
 * case's starter could act and does not hold it, or everyone it would ask is barred or has decided.
 * The starter is kept by id, so a name reads as it is now.
 */
export type StoredCause =
  | { kind: "uninvited"; sentence: string }
  | { kind: "no_holder"; role: string }
  | { kind: "starter_only"; role: string; starter_actor_id: string }
  | { kind: "barred"; role: string | null };

/** The Actors a stored cause names, whose names `causeSentence` reads: its starter, else none. */
export const causeActorIds = (cause: StoredCause | null): string[] =>
  cause?.kind === "starter_only" ? [cause.starter_actor_id] : [];

/** The engine's sentence of a stored cause, the starter named from `actors`. */
export const causeSentence = (cause: StoredCause, actors: Record<string, string>): string =>
  noOneAbleCause(
    cause.kind === "starter_only"
      ? {
          kind: "starter_only",
          role: cause.role,
          starter: actors[cause.starter_actor_id] ?? "someone",
        }
      : cause,
  );

/**
 * The cause of each requirement of Case `caseId` in `requirementIds`, which the evaluation reads as
 * no one can act on: read once the case's assignments are written, under its lock.
 */
export async function causesOf(
  tx: Tx,
  caseId: string,
  evaluation: Evaluation,
  requirementIds: readonly string[],
): Promise<Map<string, StoredCause>> {
  const causes = new Map<string, StoredCause>();
  const byRole: string[] = [];
  for (const id of requirementIds) {
    const sentence = evaluation.requirements.find((r) => r.id === id)?.noOneInvited?.sentence;
    if (sentence) causes.set(id, { kind: "uninvited", sentence });
    else byRole.push(id);
  }
  if (byRole.length === 0) return causes;
  const found = await rows<{
    requirement_id: string;
    role: string;
    role_held: boolean;
    role_reaches: boolean;
    starter_id: string;
  }>(
    tx,
    sql`SELECT DISTINCT ON (cr.requirement_id) cr.requirement_id, a.assignee_role AS role,
               COALESCE(${roleHeld(sql`a.assignee_role`, sql`a.project_id`)}, false) AS role_held,
               COALESCE(${roleReaches(sql`a.assignee_role`, sql`a.project_id`, starterOf(sql`c`))}, false) AS role_reaches,
               ${starterOf(sql`c`)} AS starter_id
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          JOIN cases c ON c.id = a.case_id
         WHERE a.case_id = ${caseId} AND a.status = 'open' AND a.assignee_role IS NOT NULL
           AND cr.requirement_id = ANY(${textArray(byRole)})
         ORDER BY cr.requirement_id, a.id`,
  );
  const at = new Map(found.map((f) => [f.requirement_id, f]));
  for (const id of byRole) {
    const f = at.get(id);
    causes.set(
      id,
      !f
        ? { kind: "barred", role: null }
        : !f.role_held
          ? { kind: "no_holder", role: f.role }
          : !f.role_reaches
            ? { kind: "starter_only", role: f.role, starter_actor_id: f.starter_id }
            : { kind: "barred", role: f.role },
    );
  }
  return causes;
}
