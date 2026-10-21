import { type NoOneAbleCause, noOneAbleCause } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { actorNames } from "../members.ts";
import { one, type Tx } from "../session/index.ts";
import { roleHeld, roleReaches, starterOf } from "./eligibility.ts";

/**
 * Why an open requirement's pools ask no one (CL-1), from what was read of its Role: no one holds
 * it, only the case's starter could act and does not hold it, or everyone it would ask is barred
 * or has decided. The list row and the notice to who manages assignments say the same.
 */
export const causeOf = (
  q: { role: string | null; role_held: boolean; role_reaches: boolean },
  starter: string | undefined,
): NoOneAbleCause =>
  q.role === null
    ? { kind: "barred", role: null }
    : !q.role_held
      ? { kind: "no_holder", role: q.role }
      : !q.role_reaches
        ? { kind: "starter_only", role: q.role, starter: starter ?? "someone" }
        : { kind: "barred", role: q.role };

/** The engine's sentence of why no one can act on open Assignment `assignmentId`'s requirement. */
export async function unattendedCause(tx: Tx, assignmentId: string): Promise<string> {
  const found = await one<{
    role: string | null;
    role_held: boolean;
    role_reaches: boolean;
    starter_id: string;
  }>(
    tx,
    sql`SELECT a.assignee_role AS role,
               COALESCE(${roleHeld(sql`a.assignee_role`, sql`a.project_id`)}, false) AS role_held,
               COALESCE(${roleReaches(sql`a.assignee_role`, sql`a.project_id`, starterOf(sql`c`))}, false) AS role_reaches,
               ${starterOf(sql`c`)} AS starter_id
          FROM assignments a JOIN cases c ON c.id = a.case_id WHERE a.id = ${assignmentId}`,
  );
  if (!found) return noOneAbleCause({ kind: "barred", role: null });
  const names = await actorNames(tx, [found.starter_id]);
  return noOneAbleCause(causeOf(found, names[found.starter_id]));
}
