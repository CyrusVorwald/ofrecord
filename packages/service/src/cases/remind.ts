import { byCodeUnit } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** An open Assignment on the Requirement a `remind` names, as read under the Case lock. */
export interface RemindedAssignment {
  id: string;
  assignee_actor_id: string | null;
  assignee_role: string | null;
}

/** Whom a `remind` tells, and what its entry and its preview record of them. */
export interface RemindTargets {
  /** Each person told, once, with the Assignment their notice names. */
  recipients: { actorId: string; assignmentId: string }[];
  /** The people named among them, and the Roles of the pools whose members are told. */
  asking: { actorIds: string[]; roles: string[] };
  /** The Requirement waits on the reminder alone, who is never told of their own reminder. */
  onlyYou: boolean;
}

/**
 * Whom a `remind` reminds (wave 7, CL-3), the one computation the notices and the history entry
 * both read, so the entry names exactly whom the notices go to. A named Assignment tells its person
 * while the Requirement waits on them; a pool tells the people it waits on that no named Assignment
 * asks, and the entry names the pool by its Role, never its members (DECISIONS.md). Only a person
 * (a Member or an External Participant) is told, and never the person reminding: their own name
 * leaves the recipients and the entry, and a pool none of whose others it waits on is not named.
 */
export function remindTargets(input: {
  open: readonly RemindedAssignment[];
  waitingOn: readonly string[];
  persons: ReadonlySet<string>;
  self: string;
}): RemindTargets {
  const { open, persons, self } = input;
  const waiting = input.waitingOn.filter((id) => persons.has(id));
  const recipients = new Map<string, string>();
  for (const a of open)
    if (a.assignee_actor_id && waiting.includes(a.assignee_actor_id))
      if (!recipients.has(a.assignee_actor_id)) recipients.set(a.assignee_actor_id, a.id);
  const named = [...recipients.keys()];
  const pools = open.filter((a) => !a.assignee_actor_id && a.assignee_role);
  const pool = pools[0];
  const pooled = pool ? waiting.filter((id) => !recipients.has(id)) : [];
  if (pool) for (const id of pooled) recipients.set(id, pool.id);
  const asked = recipients.has(self);
  recipients.delete(self);
  const others = pooled.filter((id) => id !== self);
  return {
    recipients: [...recipients].map(([actorId, assignmentId]) => ({ actorId, assignmentId })),
    asking: {
      actorIds: named.filter((id) => id !== self).sort(byCodeUnit),
      roles: others.length
        ? [...new Set(pools.map((a) => a.assignee_role as string))].sort(byCodeUnit)
        : [],
    },
    onlyYou: asked && recipients.size === 0,
  };
}

/** Which of `ids` are people a notice can reach: Members and External Participants. */
export async function personsAmong(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM actors WHERE id = ANY(${uuidArray([...ids])}) AND kind IN ('member', 'external_participant')`,
  );
  return new Set(found.map((a) => a.id));
}
