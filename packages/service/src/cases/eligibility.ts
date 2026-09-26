import { memberKey } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { activeGrants } from "../permissions.ts";
import { rows, type Tx } from "../session/index.ts";

/**
 * Who may work toward each Requirement (docs/tenancy-and-authorization.md, Permissions and Roles):
 * under a Role policy, the active Members holding that Role in the Project or Organization-wide;
 * under a members policy, the named Members by email. Disabled Actors are never eligible.
 */
export async function resolveEligibility(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
): Promise<Record<string, string[]>> {
  const grants = await rows<{ role: string; project_id: string | null; actor_id: string }>(
    tx,
    sql`SELECT g.role, g.project_id, g.actor_id
          FROM ${activeGrants} JOIN actors a ON a.id = g.actor_id
         WHERE g.member_status = 'active' AND a.disabled_at IS NULL
           AND (g.project_id IS NULL OR g.project_id = ${projectId})`,
  );
  const members = await rows<{ email: string; actor_id: string }>(
    tx,
    sql`SELECT lower(m.email) AS email, m.actor_id FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE m.status = 'active' AND a.disabled_at IS NULL`,
  );
  const byEmail = new Map(members.map((m) => [m.email, m.actor_id]));
  const out: Record<string, string[]> = {};
  for (const r of requirements) {
    const policy = r.assignment;
    if ("role" in policy) {
      out[r.id] = [
        ...new Set(grants.filter((g) => g.role === policy.role).map((g) => g.actor_id)),
      ].sort();
    } else {
      out[r.id] = policy.members
        .map((e) => byEmail.get(memberKey(e)))
        .filter((id): id is string => id !== undefined)
        .sort();
    }
  }
  return out;
}
