import { memberKey } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { activeGrants, readAllCases } from "../permissions.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/**
 * Whether a Role pool asks the Actor (docs/tenancy-and-authorization.md, Eligibility). The one
 * predicate for eligibility and for what waits on a person in the inbox and the case list.
 */
export const poolAsks = (actor: SQL, role: SQL, projectId: SQL, starterId: SQL): SQL => {
  const holds = (what: SQL) =>
    sql`EXISTS (SELECT 1 FROM ${activeGrants} WHERE g.actor_id = ${actor} AND g.member_status = 'active'
          AND (g.project_id IS NULL OR g.project_id = ${projectId}) AND ${what})`;
  return sql`(${holds(sql`g.role = ${role}`)}
    AND (${actor} = ${starterId} OR ${holds(sql`${readAllCases} = ANY(g.permissions)`)}))`;
};

/** Who may work toward each Requirement (docs/tenancy-and-authorization.md, Eligibility). */
export async function resolveEligibility(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
  starterId: string,
): Promise<Record<string, string[]>> {
  const roles = requirements.flatMap((r) => ("role" in r.assignment ? [r.assignment.role] : []));
  const pooled = await rows<{ role: string; actor_id: string }>(
    tx,
    sql`SELECT r.role, m.actor_id FROM members m JOIN actors a ON a.id = m.actor_id,
                unnest(${textArray(roles)}) AS r(role)
         WHERE a.disabled_at IS NULL
           AND ${poolAsks(sql`m.actor_id`, sql`r.role`, sql`${projectId}::uuid`, sql`${starterId}::uuid`)}`,
  );
  const emails = requirements.flatMap((r) =>
    "members" in r.assignment ? r.assignment.members.map(memberKey) : [],
  );
  const members = await rows<{ email: string; actor_id: string }>(
    tx,
    sql`SELECT lower(m.email) AS email, m.actor_id FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE m.status = 'active' AND a.disabled_at IS NULL AND lower(m.email) = ANY(${textArray(emails)})`,
  );
  const byEmail = new Map(members.map((m) => [m.email, m.actor_id]));
  const out: Record<string, string[]> = {};
  for (const r of requirements) {
    const policy = r.assignment;
    out[r.id] = (
      "role" in policy
        ? [...new Set(pooled.filter((p) => p.role === policy.role).map((p) => p.actor_id))]
        : [
            ...new Set(
              policy.members
                .map((e) => byEmail.get(memberKey(e)))
                .filter((id): id is string => id !== undefined),
            ),
          ]
    ).sort();
  }
  return out;
}
