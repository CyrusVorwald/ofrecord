import { delegationStanding } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import { holdersOf } from "../permissions.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { waitingOn as waitsOn } from "./eligibility.ts";
import type { LoadedCase } from "./load-state.ts";

/** An open Assignment on the Requirement a `remind` names, as read under the Case lock. */
export interface RemindedAssignment {
  id: string;
  assignee_actor_id: string | null;
  assignee_role: string | null;
}

/** An open Assignment and the Actors the Requirement waits on whom it reaches. */
export interface Asking {
  assignmentId: string;
  /** The Role of a pool; null for an Assignment that names its Actor. */
  role: string | null;
  reaches: readonly string[];
}

/** Whom a `remind` tells, and what its entry and its preview record of them. */
export interface RemindTargets {
  /** Each person told, once, with the Assignment their notice names. */
  recipients: { actorId: string; assignmentId: string }[];
  /** The people named among them, and the Roles of the pools some member of which is told. */
  asking: { actorIds: string[]; roles: string[] };
  /** It waits on the reminder alone (or on whom they decide for), who is never told. */
  onlyYou: boolean;
  /** The Actors it waits on that read no notice, when no one could be told in their place. */
  unreached: string[];
}

/**
 * Whom a `remind` reminds (wave 7, CL-3), the one computation the notices and the history entry
 * both read, so the entry names exactly whom the notices go to. Each open Assignment tells the
 * people the Requirement waits on whom it reaches: a named one its person, a pool the members its
 * Role reaches, and the entry names such a pool by its Role, never its members (DECISIONS.md), and
 * only once it told one of them. An Actor asked that is not a person (an App, an Agent), which
 * reads no notice, is reminded through the people a deadline's notice would go to in its place:
 * the Requirement's escalation, else the administrators (ADR 0017, section 8), named in the entry.
 * The person reminding is never told, nor a delegator whose work they may do now (2); a delegate
 * whose delegation from them is in force is told in their place.
 */
export function remindTargets(input: {
  asking: readonly Asking[];
  persons: ReadonlySet<string>;
  self: string;
  /** The delegations in force now over the Requirement's kind. */
  delegations: readonly { from: string; to: string }[];
  addressees: { escalation: readonly string[]; administrators: readonly string[] };
}): RemindTargets {
  const { persons, self, delegations } = input;
  const yours = new Set([self, ...delegations.filter((d) => d.to === self).map((d) => d.from)]);
  const yourDelegates = delegations.filter((d) => d.from === self).map((d) => d.to);
  const told = toldOnce(yours);
  for (const a of input.asking) tellAsked(told, a, { persons, self, yourDelegates });
  const unreachable = input.asking.filter((a) => a.reaches.some((id) => !persons.has(id)));
  const [first] = unreachable;
  if (first)
    for (const id of standInsFor(input.addressees, persons)) told.add(id, first.assignmentId, null);
  const anyone = told.recipients.size > 0;
  const asksYou = input.asking.some((a) => a.reaches.some((id) => yours.has(id)));
  return {
    recipients: [...told.recipients].map(([actorId, assignmentId]) => ({ actorId, assignmentId })),
    asking: { actorIds: [...told.named].sort(byCodeUnit), roles: [...told.roles].sort(byCodeUnit) },
    onlyYou: !anyone && asksYou,
    unreached: anyone
      ? []
      : [...new Set(unreachable.flatMap((a) => a.reaches.filter((id) => !persons.has(id))))],
  };
}

/** Tells whom one Assignment reaches, and a reminder's own delegate in their place. */
function tellAsked(
  told: ReturnType<typeof toldOnce>,
  a: Asking,
  at: { persons: ReadonlySet<string>; self: string; yourDelegates: readonly string[] },
) {
  for (const id of a.reaches) if (at.persons.has(id)) told.add(id, a.assignmentId, a.role);
  if (a.reaches.includes(at.self))
    for (const to of at.yourDelegates) told.add(to, a.assignmentId, null);
}

/** Whom an Actor that reads no notice is reminded through: the escalation, else the administrators. */
const standInsFor = (
  addressees: { escalation: readonly string[]; administrators: readonly string[] },
  persons: ReadonlySet<string>,
) => {
  const escalation = addressees.escalation.filter((id) => persons.has(id));
  return escalation.length ? escalation : addressees.administrators;
};

/** The people told, each once under the first Assignment that reached them, never `yours`. */
function toldOnce(yours: ReadonlySet<string>) {
  const recipients = new Map<string, string>();
  const named = new Set<string>();
  const roles = new Set<string>();
  const add = (actorId: string, assignmentId: string, role: string | null) => {
    if (yours.has(actorId) || recipients.has(actorId)) return;
    recipients.set(actorId, assignmentId);
    if (role) roles.add(role);
    else named.add(actorId);
  };
  return { recipients, named, roles, add };
}

/** Which of `ids` are people a notice can reach: Members and External Participants. */
async function personsAmong(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM actors WHERE id = ANY(${uuidArray([...ids])}) AND kind IN ('member', 'external_participant')`,
  );
  return new Set(found.map((a) => a.id));
}

/**
 * `remindTargets` read for a Requirement under the Case lock: whom each open Assignment reaches of
 * those the evaluation says it waits on (a pool by the predicate eligibility uses, so each member
 * is filed under the pool whose Role reaches them), who of them is a person, the delegations in
 * force over its kind, and the people an Actor that is not a person is reminded through.
 */
export async function readRemindTargets(
  tx: Tx,
  input: {
    loaded: LoadedCase;
    open: readonly RemindedAssignment[];
    requirement:
      | { id: string; kind: Requirement["kind"]; waitingOn: readonly string[] }
      | undefined;
    self: string;
    now: Date;
  },
): Promise<RemindTargets> {
  const { loaded, open, requirement, self, now } = input;
  const waiting = [...(requirement?.waitingOn ?? [])];
  const pools = open.filter((a) => !a.assignee_actor_id && a.assignee_role);
  const pooled = pools.length
    ? await rows<{ id: string; actor_id: string }>(
        tx,
        sql`SELECT a.id, m.actor_id FROM assignments a JOIN cases c ON c.id = a.case_id
              JOIN members m ON m.actor_id = ANY(${uuidArray(waiting)})
             WHERE a.id = ANY(${uuidArray(pools.map((p) => p.id))}) AND ${waitsOn(sql`m.actor_id`)}
             ORDER BY a.id, m.actor_id`,
      )
    : [];
  const asking: Asking[] = open.map((a) => ({
    assignmentId: a.id,
    role: a.assignee_actor_id ? null : a.assignee_role,
    reaches: a.assignee_actor_id
      ? waiting.filter((id) => id === a.assignee_actor_id)
      : waiting.filter((id) => pooled.some((p) => p.id === a.id && p.actor_id === id)),
  }));
  const escalation = requirement ? (loaded.state.escalationEligibility[requirement.id] ?? []) : [];
  const persons = await personsAmong(tx, [...waiting, ...escalation]);
  const kind = requirement?.kind;
  const delegations = loaded.state.delegations.filter(
    (d) => kind && d.kinds.includes(kind) && delegationStanding(d, now) === "in_force",
  );
  const named = asking.flatMap((a) => a.reaches);
  return remindTargets({
    asking,
    persons,
    self,
    delegations,
    addressees: {
      escalation,
      administrators: named.some((id) => !persons.has(id)) ? await holdersOf(tx, "org.manage") : [],
    },
  });
}
