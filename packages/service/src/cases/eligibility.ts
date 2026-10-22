import { type CaseState, memberKey } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { grantsInForce, readAllCases } from "../permissions.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { starterOf } from "./starter.ts";

/**
 * Whether the Actor holds what `what` asks of a grant in force now, or at `at`, in the Project or
 * across the Organization.
 */
const granted = (actor: SQL, projectId: SQL, what: SQL, at?: Date) =>
  sql`EXISTS (SELECT 1 FROM ${grantsInForce(at)} WHERE g.actor_id = ${actor} AND g.member_status = 'active'
        AND (g.project_id IS NULL OR g.project_id = ${projectId}) AND ${what})`;
const permits = (permission: string) => sql`${permission} = ANY(g.permissions)`;

/**
 * Whether a Role pool asks the Actor (docs/tenancy-and-authorization.md, Eligibility), by the
 * grants in force now or at `at`. The one predicate for eligibility and for what waits on a person
 * in the inbox and the case list.
 */
const poolAsks = (actor: SQL, role: SQL, projectId: SQL, starterId: SQL, at?: Date): SQL =>
  sql`(${granted(actor, projectId, sql`g.role = ${role}`, at)}
    AND (${actor} = ${starterId} OR ${granted(actor, projectId, permits(readAllCases), at)}))`;

/**
 * Why a Role pool of Case `c` asks no one, beside `poolAsks` (CL-1), once the evaluation says no
 * one can act: whether any enabled active Member holds the Role in the Project, and whether any of
 * them may act on this Case as the pool reads it, its separation of duties aside. Neither, and no
 * one holds it; the first alone, and only the starter could act; both, and everyone it would ask is
 * barred or has decided (`causesOf`).
 */
export const roleHeld = (role: SQL, projectId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM members m JOIN actors ac ON ac.id = m.actor_id
       WHERE ac.disabled_at IS NULL AND ${granted(sql`m.actor_id`, projectId, sql`g.role = ${role}`)})`;
export const roleReaches = (role: SQL, projectId: SQL, starterId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM members m JOIN actors ac ON ac.id = m.actor_id
       WHERE ac.disabled_at IS NULL AND ${poolAsks(sql`m.actor_id`, role, projectId, starterId)})`;

/**
 * Each Role of the Organization with the people a Role pool on it asks in the Project now, by
 * Actor id (wave 7, AU-8): enabled active Members it is granted to there or across the
 * Organization, who read every case, by `poolAsks` with no starter. What "Who is asked" reaches
 * today, and what verification counts.
 */
export async function roleHolders(tx: Tx, projectId: string): Promise<Record<string, string[]>> {
  const roles = await rows<{ name: string }>(tx, sql`SELECT name FROM roles ORDER BY name`);
  const held = await rows<{ role: string; actor_id: string }>(
    tx,
    sql`SELECT r.name AS role, m.actor_id FROM roles r, members m JOIN actors ac ON ac.id = m.actor_id
         WHERE ac.disabled_at IS NULL AND m.status = 'active'
           AND ${poolAsks(sql`m.actor_id`, sql`r.name`, sql`${projectId}::uuid`, sql`NULL::uuid`)}
         ORDER BY r.name, m.actor_id`,
  );
  const out: Record<string, string[]> = Object.fromEntries(roles.map((r) => [r.name, []]));
  for (const h of held) out[h.role]?.push(h.actor_id);
  return out;
}

/**
 * Whether delegation `d` can hold at `instant` or later (docs/tenancy-and-authorization.md,
 * Delegation): not ended or revoked by then, and its delegate still reads every Case of its Project
 * and completes Assignments there. The engine decides the rest by `now` (`delegationStanding`).
 */
export const delegationStands = (instant: Date): SQL => {
  const may = (permission: string) =>
    granted(sql`d.to_actor_id`, sql`d.project_id`, permits(permission));
  return sql`(d.ends_at > ${instant} AND (d.revoked_at IS NULL OR d.revoked_at > ${instant})
    AND ${may(readAllCases)} AND ${may("project.assignments.complete")})`;
};

export const uuid = (id: string): SQL => sql`${id}::uuid`;

/**
 * Whether open Assignment `a` of Case `c` asks anyone: it names an Actor, or its pool asks an
 * enabled Member it does not bar, by the rule eligibility uses. A pool that asks no one, on a Case
 * an administrator started for someone else, reads as the Case page reads it.
 */
export const asksAnyone = sql`(a.assignee_actor_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM members m JOIN actors ac ON ac.id = m.actor_id
         WHERE ac.disabled_at IS NULL AND NOT (m.actor_id = ANY(a.barred_actor_ids))
           AND ${poolAsks(sql`m.actor_id`, sql`a.assignee_role`, sql`a.project_id`, starterOf(sql`c`))}))`;

/**
 * Whether open Assignment `a` (or the one aliased `as`) of Case `c` waits on the Actor: it names
 * them, or its pool asks them by the rule eligibility uses and does not bar them (separation of
 * duties, or already decided). One predicate for `list-assignments` with `mine`, `list-cases` by
 * assignee, `list-unread-cases` unassigned, and the delegator a delegate decides for, so the inbox,
 * the Case list, and the unread list agree.
 */
export const waitingOn = (actor: SQL, as = sql.raw("a")): SQL =>
  sql`(${as}.assignee_actor_id = ${actor} OR (${as}.assignee_actor_id IS NULL AND ${as}.status = 'open'
        AND NOT (${actor} = ANY(${as}.barred_actor_ids))
        AND ${poolAsks(actor, sql`${as}.assignee_role`, sql`${as}.project_id`, starterOf(sql`c`))}))`;

/**
 * The delegator open Assignment `a` (or `as`) of Case `c`, Requirement `cr`, waits on, whose
 * delegation to the Actor is in force at `now` for its kind (2), the first by id when several; else
 * null. The SQL twin of the engine's `delegatorsOf`, which the two change together with.
 */
export const delegatorOf = (actorId: string, now: Date, as = sql.raw("a")): SQL =>
  sql`(SELECT d.from_actor_id FROM delegations d
        WHERE d.to_actor_id = ${uuid(actorId)} AND d.project_id = ${as}.project_id AND cr.kind = ANY(d.requirement_kinds)
          AND d.starts_at <= ${now} AND ${delegationStands(now)}
          AND NOT (${uuid(actorId)} = ANY(${as}.barred_actor_ids)) AND ${waitingOn(sql`d.from_actor_id`, as)}
        ORDER BY d.from_actor_id LIMIT 1)`;

/**
 * Whether open Assignment `a` of Case `c`, Requirement `cr`, is in the Actor's My work, which shows
 * one row per Requirement (docs/client-architecture.md, My work): it waits on them, or on a
 * delegator whose delegation to them is in force (2) while no other open Assignment of the
 * Requirement waits on them and none earlier waits on a delegator of theirs.
 */
export const inMyWork = (actorId: string, now: Date): SQL => {
  const me = uuid(actorId);
  const o = sql.raw("o");
  return sql`(${waitingOn(me)} OR (${delegatorOf(actorId, now)} IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM assignments o WHERE o.case_requirement_id = a.case_requirement_id
      AND o.status = 'open' AND o.id <> a.id
      AND (${waitingOn(me, o)} OR (o.id < a.id AND ${delegatorOf(actorId, now, o)} IS NOT NULL)))))`;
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
    granted(sql`m.actor_id`, sql`c.project_id`, permits(permission));
  return sql`(SELECT m.actor_id, a.display_name FROM cases c, members m JOIN actors a ON a.id = m.actor_id
     WHERE c.id = ${caseId} AND m.status = 'active' AND a.disabled_at IS NULL AND ${may("project.read")}
       AND (${may(readAllCases)} OR m.actor_id = ${starterOf(sql`c`)}
         OR m.actor_id IN (SELECT assignee_actor_id FROM assignments WHERE case_id = c.id AND assignee_actor_id IS NOT NULL)
         OR m.actor_id IN (SELECT actor_id FROM decisions WHERE case_id = c.id))) r`;
};

/**
 * Who may work toward each Requirement under its assignment policy (docs/tenancy-and-authorization.md,
 * Eligibility); whom each one's escalation names, who the engine decides by `now` join
 * (docs/process-definition.md, Deadlines); and who besides `project.route` may add each
 * discretionary one, the holders of a Role its `plannableBy` names, whom the one predicate a Role
 * pool asks by resolves (docs/case-model.md, Authority). A `partyAttribute` policy asks the enabled
 * External Participants of the Party the Case's facts name now, or no one where the deployment
 * sends them no links (2), and `parties` names each such Party, for the engine's sentences. A Case
 * read as of an instant resolves Role pools by the grants in force then (docs/audit-package.md).
 */
export async function resolveEligibility(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
  starterId: string,
  party: PartyFacts,
  asOf?: Date | null,
): Promise<{
  eligibility: Record<string, string[]>;
  plannable: Record<string, string[]>;
  escalationEligibility: Record<string, string[]>;
  fallbackEligibility: Record<string, string[]>;
  parties: Record<string, string>;
}> {
  const planned = requirements.filter((r) => r.discretionary && r.plannableBy?.length);
  const escalated = requirements.flatMap((r) =>
    r.escalation ? [{ id: r.id, policy: r.escalation.to }] : [],
  );
  const fallbacks = requirements.flatMap((r) =>
    r.fallback ? [{ id: r.id, policy: r.fallback }] : [],
  );
  const policies = [
    ...requirements.map((r) => r.assignment),
    ...escalated.map((e) => e.policy),
    ...fallbacks.map((f) => f.policy),
  ];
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
               AND ${poolAsks(sql`m.actor_id`, sql`r.role`, sql`${projectId}::uuid`, sql`${starterId}::uuid`, asOf ?? undefined)}`,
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
  const { invitedFor, parties } = await partyPeople(tx, policies, party);
  const apps = await installedApps(tx, projectId, policies, asOf ?? undefined);
  const asks = (policy: Requirement["assignment"]): string[] =>
    "role" in policy
      ? holding([policy.role])
      : "partyAttribute" in policy
        ? invitedFor(policy.partyAttribute)
        : "app" in policy
          ? (apps.get(policy.app) ?? [])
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
    fallbackEligibility: Object.fromEntries(fallbacks.map((f) => [f.id, asks(f.policy)])),
    parties,
  };
}

/**
 * The App Actor of each App an `app` policy names, by slug (ADR 0014, section 1): the Installation
 * live in the Case's Project now, or at `at`, whose App Actor is enabled; none when it is not
 * installed there, so the Requirement waits on no one.
 */
async function installedApps(
  tx: Tx,
  projectId: string,
  policies: readonly Requirement["assignment"][],
  at?: Date,
): Promise<Map<string, string[]>> {
  const slugs = [...new Set(policies.flatMap((p) => ("app" in p ? [p.app] : [])))];
  if (!slugs.length) return new Map();
  const live = at
    ? sql`i.created_at <= ${at} AND (i.uninstalled_at IS NULL OR i.uninstalled_at > ${at})`
    : sql`i.uninstalled_at IS NULL AND a.disabled_at IS NULL`;
  const found = await rows<{ slug: string; actor_id: string }>(
    tx,
    sql`SELECT i.slug, i.actor_id FROM installations i JOIN actors a ON a.id = i.actor_id
         WHERE i.slug = ANY(${textArray(slugs)}) AND ${projectId}::uuid = ANY(i.project_ids) AND ${live}`,
  );
  return new Map(found.map((f) => [f.slug, [f.actor_id]]));
}

/** A Case's values now, which name a `partyAttribute` policy's Party, and whether links reach its people (2). */
export interface PartyFacts {
  facts: CaseState["facts"];
  links: boolean;
}

/**
 * The enabled External Participants of the Party each `partyAttribute` policy's fact names, sorted,
 * none where `links` is off, and the display name of each such Party (2; docs/process-definition.md,
 * assignment policies).
 */
async function partyPeople(
  tx: Tx,
  policies: readonly Requirement["assignment"][],
  { facts, links }: PartyFacts,
) {
  const partyOf = (slug: string) => {
    const id = facts[slug];
    return typeof id === "string" ? id : undefined;
  };
  const ids = [
    ...new Set(policies.flatMap((p) => ("partyAttribute" in p ? [partyOf(p.partyAttribute)] : []))),
  ].filter((id): id is string => id !== undefined);
  const invited =
    ids.length && links
      ? await rows<{ party_record_id: string; actor_id: string }>(
          tx,
          sql`SELECT ep.party_record_id, ep.actor_id FROM external_participants ep JOIN actors a ON a.id = ep.actor_id
             WHERE a.disabled_at IS NULL AND ep.party_record_id = ANY(${uuidArray(ids)})`,
        )
      : [];
  const names = await recordDisplayNames(
    tx,
    ids.map((id) => ({ record_id: id, number: 0 })),
    null,
  );
  return {
    invitedFor: (slug: string) =>
      invited
        .filter((i) => i.party_record_id === partyOf(slug))
        .map((i) => i.actor_id)
        .sort(),
    parties: Object.fromEntries(
      ids.flatMap((id) => {
        const name = names.text(id);
        return name ? [[id, name]] : [];
      }),
    ),
  };
}

/**
 * How many have decided a Case Requirement in a way that counts toward it, each person once: its
 * satisfying Decisions not superseded, as of `at`. With its rule, it says how many
 * decisions it still needs, which joins the people it waits on as the case page does (`pendingOf`).
 */
export const decidedOn = (at: Date) =>
  sql`(SELECT count(DISTINCT COALESCE(d.on_behalf_of_actor_id, d.actor_id))::int FROM decisions d
        WHERE d.case_requirement_id = cr.id AND d.effect IN ('satisfies', 'satisfies_with_condition')
          AND d.superseded_by_history_id IS NULL AND d.created_at <= ${at})`;
