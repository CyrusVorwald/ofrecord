import { memberKey } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { activeGrants, readAllCases } from "../permissions.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/** Whether the Actor holds what `what` asks of a grant in force, in the Project or across the Organization. */
const holds = (actor: SQL, projectId: SQL, what: SQL) =>
  sql`EXISTS (SELECT 1 FROM ${activeGrants} WHERE g.actor_id = ${actor} AND g.member_status = 'active'
        AND (g.project_id IS NULL OR g.project_id = ${projectId}) AND ${what})`;
const permits = (permission: string) => sql`${permission} = ANY(g.permissions)`;

/**
 * Whether a Role pool asks the Actor (docs/tenancy-and-authorization.md, Eligibility). The one
 * predicate for eligibility and for what waits on a person in the inbox and the case list.
 */
export const poolAsks = (actor: SQL, role: SQL, projectId: SQL, starterId: SQL): SQL =>
  sql`(${holds(actor, projectId, sql`g.role = ${role}`)}
    AND (${actor} = ${starterId} OR ${holds(actor, projectId, permits(readAllCases))}))`;

/**
 * Whether delegation `d` can hold at `instant` or later (docs/tenancy-and-authorization.md,
 * Delegation): not ended or revoked by then, and its delegate still reads every Case of its Project
 * and completes Assignments there. The engine decides the rest by `now` (`delegationStanding`).
 */
export const delegationStands = (instant: Date): SQL => {
  const may = (permission: string) =>
    holds(sql`d.to_actor_id`, sql`d.project_id`, permits(permission));
  return sql`(d.ends_at > ${instant} AND (d.revoked_at IS NULL OR d.revoked_at > ${instant})
    AND ${may(readAllCases)} AND ${may("project.assignments.complete")})`;
};

/**
 * The active Members with enabled Actors who can read a Case, as a table `r` of `actor_id` and
 * `display_name` (docs/tenancy-and-authorization.md): holding `project.read` in its Project and
 * either `read_all` there or a part in the Case, its starter, an assignee, or a decider. Those are
 * the rows `case_participants` holds, which row-level security reads but shows each person only
 * their own: its triggers copy them on insert, a reassignment inserts a new Assignment, and the
 * grants refuse updating those columns. Who a comment may mention, and whom a notice about one
 * may still reach.
 */
export const caseReaders = (caseId: string): SQL => {
  const may = (permission: string) =>
    holds(sql`m.actor_id`, sql`c.project_id`, permits(permission));
  return sql`(SELECT m.actor_id, a.display_name FROM cases c, members m JOIN actors a ON a.id = m.actor_id
     WHERE c.id = ${caseId} AND m.status = 'active' AND a.disabled_at IS NULL AND ${may("project.read")}
       AND (${may(readAllCases)} OR m.actor_id = c.created_by_actor_id
         OR m.actor_id IN (SELECT assignee_actor_id FROM assignments WHERE case_id = c.id AND assignee_actor_id IS NOT NULL)
         OR m.actor_id IN (SELECT actor_id FROM decisions WHERE case_id = c.id))) r`;
};

/**
 * Who may work toward each Requirement under its assignment policy (docs/tenancy-and-authorization.md,
 * Eligibility); whom each one's escalation names, who the engine decides by `now` join
 * (docs/process-definition.md, Deadlines); and who besides `project.route` may add each
 * discretionary one, the holders of a Role its `plannableBy` names, whom the one predicate a Role
 * pool asks by resolves (docs/case-model.md, Authority).
 */
export async function resolveEligibility(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
  starterId: string,
): Promise<{
  eligibility: Record<string, string[]>;
  plannable: Record<string, string[]>;
  escalationEligibility: Record<string, string[]>;
}> {
  const planned = requirements.filter((r) => r.discretionary && r.plannableBy?.length);
  const escalated = requirements.flatMap((r) =>
    r.escalation ? [{ id: r.id, policy: r.escalation.to }] : [],
  );
  const policies = [...requirements.map((r) => r.assignment), ...escalated.map((e) => e.policy)];
  const roles = [
    ...policies.flatMap((p) => ("role" in p ? [p.role] : [])),
    ...planned.flatMap((r) => r.plannableBy ?? []),
  ];
  const pooled = roles.length
    ? await rows<{ role: string; actor_id: string }>(
        tx,
        sql`SELECT r.role, m.actor_id FROM members m JOIN actors a ON a.id = m.actor_id,
                    unnest(${textArray([...new Set(roles)])}) AS r(role)
             WHERE a.disabled_at IS NULL
               AND ${poolAsks(sql`m.actor_id`, sql`r.role`, sql`${projectId}::uuid`, sql`${starterId}::uuid`)}`,
      )
    : [];
  const holding = (names: string[]) =>
    [...new Set(pooled.filter((p) => names.includes(p.role)).map((p) => p.actor_id))].sort();
  const emails = policies.flatMap((p) => ("members" in p ? p.members.map(memberKey) : []));
  const members = emails.length
    ? await rows<{ email: string; actor_id: string }>(
        tx,
        sql`SELECT lower(m.email) AS email, m.actor_id FROM members m JOIN actors a ON a.id = m.actor_id
             WHERE m.status = 'active' AND a.disabled_at IS NULL AND lower(m.email) = ANY(${textArray(emails)})`,
      )
    : [];
  const byEmail = new Map(members.map((m) => [m.email, m.actor_id]));
  const asks = (policy: Requirement["assignment"]) =>
    "role" in policy
      ? holding([policy.role])
      : [
          ...new Set(
            policy.members
              .map((e) => byEmail.get(memberKey(e)))
              .filter((id): id is string => id !== undefined),
          ),
        ].sort();
  return {
    eligibility: Object.fromEntries(requirements.map((r) => [r.id, asks(r.assignment)])),
    plannable: Object.fromEntries(planned.map((r) => [r.id, holding(r.plannableBy ?? [])])),
    escalationEligibility: Object.fromEntries(escalated.map((e) => [e.id, asks(e.policy)])),
  };
}
