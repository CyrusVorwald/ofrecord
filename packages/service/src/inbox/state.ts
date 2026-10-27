import { uuidv7 } from "@ofrecord/db/ids";
import type { InboxGroupState } from "@ofrecord/schemas/contracts/inbox";
import { sql } from "drizzle-orm";
import { asSystem } from "../permissions.ts";
import { writeEvents } from "../registry/context.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, lockTx, lockTxShared, textArray, uuidArray } from "../sql.ts";
import { type GroupRow, groupKeyOf, inboxGroups } from "./groups.ts";
import { urgent } from "./rank.ts";

/**
 * Writing a Member's inbox state (ADR 0012): each write reads the groups it names as the Member's
 * notices make them, works out each group's next marks from its own, and stores them in one
 * statement; a group that changed is announced in one `inbox_state.changed` event that only that
 * Member reads. A soft write of their own, which changes no case.
 */

/** A group's stored marks. */
export interface Marks {
  read_through: Date | null;
  done_through: Date | null;
  snoozed_until: Date | null;
  snoozed_at: Date | null;
  unsnoozed_at: Date | null;
  marked_unread_at: Date | null;
}

const none: Marks = {
  read_through: null,
  done_through: null,
  snoozed_until: null,
  snoozed_at: null,
  unsnoozed_at: null,
  marked_unread_at: null,
};

/** A group as a write sees it: what `inboxGroups` reads, and its stored marks. */
export type Group = GroupRow & { marks: Marks };

const fields = Object.keys(none) as (keyof Marks)[];
const same = (a: Marks, b: Marks) => fields.every((f) => a[f]?.getTime() === b[f]?.getTime());

/** The later of two instants, a null counting as none. */
export const later = (a: Date | null, b: Date): Date => (a && a > b ? a : b);

/** The Member's groups by key, those they have no notice in left out; `where` narrows them. */
async function groupsOf(
  tx: Tx,
  me: string,
  now: Date,
  keys: readonly string[] | null,
): Promise<Group[]> {
  const found = await rows<GroupRow & { marks: Record<keyof Marks, string | null> | null }>(
    tx,
    sql`SELECT g.*, to_jsonb(s) AS marks FROM ${inboxGroups(me, now)} g
          LEFT JOIN (SELECT group_key, read_through, done_through, snoozed_until, snoozed_at, unsnoozed_at, marked_unread_at
                       FROM inbox_states WHERE actor_id = ${me}) s ON s.group_key = g.group_key
         WHERE ${keys === null ? sql`true` : sql`g.group_key = ANY(${textArray([...keys])})`}
         ORDER BY g.group_key`,
  );
  return found.map((g) => ({
    ...g,
    marks: Object.fromEntries(
      fields.map((f) => [f, g.marks?.[f] ? new Date(g.marks[f] as string) : null]),
    ) as unknown as Marks,
  }));
}

export const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The group as the write left it, with its marks before. */
const stateOf = (key: string, before: Marks, after: Marks): InboxGroupState => ({
  group_key: key,
  read_through: iso(after.read_through),
  done_through: iso(after.done_through),
  snoozed_until: iso(after.snoozed_until),
  previous: {
    read_through: iso(before.read_through),
    done_through: iso(before.done_through),
    snoozed_until: iso(before.snoozed_until),
  },
});

/** Stores each group's next marks in one statement. */
async function store(tx: Tx, scope: Scope, me: string, changed: [Group, Marks][]) {
  const each = changed.map(([g, m]) => ({
    id: uuidv7(),
    project_id: g.project_id,
    case_id: g.case_id,
    group_key: g.group_key,
    ...Object.fromEntries(fields.map((f) => [f, iso(m[f])])),
  }));
  await tx.execute(
    sql`INSERT INTO inbox_states (id, organization_id, project_id, case_id, actor_id, group_key, read_through, done_through, snoozed_until, snoozed_at, unsnoozed_at, marked_unread_at, created_by_actor_id)
        SELECT s.id, ${scope.organizationId}::uuid, s.project_id, s.case_id, ${me}::uuid, s.group_key, s.read_through, s.done_through, s.snoozed_until, s.snoozed_at, s.unsnoozed_at, s.marked_unread_at, ${me}::uuid
          FROM jsonb_to_recordset(${jsonb(each)}) AS s(id uuid, project_id uuid, case_id uuid, group_key text, read_through timestamptz, done_through timestamptz, snoozed_until timestamptz, snoozed_at timestamptz, unsnoozed_at timestamptz, marked_unread_at timestamptz)
        ON CONFLICT (organization_id, actor_id, group_key) DO UPDATE SET
          read_through = EXCLUDED.read_through, done_through = EXCLUDED.done_through,
          snoozed_until = EXCLUDED.snoozed_until, snoozed_at = EXCLUDED.snoozed_at,
          unsnoozed_at = EXCLUDED.unsnoozed_at, marked_unread_at = EXCLUDED.marked_unread_at`,
  );
}

/** The event that reads the Member's inbox again: theirs alone, whom its payload names. */
export const inboxChanged = (me: string, keys: readonly string[]) => ({
  type: "inbox_state.changed" as const,
  subjectId: me,
  projectId: null,
  payload: { actor_id: me, group_keys: [...keys] },
});

/**
 * The one order every transaction takes the locks an Inbox's marks depend on (wave 7, daily review
 * R2): first the cases, by id (a command holds its case's row from `loadCase`, `FOR NO KEY UPDATE`;
 * a notice that asks something of someone holds it `FOR SHARE`, here); then the Member's inbox, and
 * then its groups by key (`lockGroups`). No inbox write then takes a case's row, so two
 * transactions never wait on each other's locks in turn: a decision that writes a Return and marks
 * its decider's row, and a comment that mentions both, take the case first, one after the other.
 * Answers once the cases are held, as the System, since the writer of a notice may not change the
 * case.
 */
export async function holdCases(tx: Tx, scope: Scope, caseIds: readonly string[]): Promise<void> {
  const ids = [...new Set(caseIds)].sort();
  if (ids.length === 0) return;
  await asSystem(tx, scope, (inner) =>
    inner.execute(sql`SELECT 1 FROM cases WHERE id = ANY(${uuidArray(ids)}) ORDER BY id FOR SHARE`),
  );
}

/**
 * Writes of one group of a Member's inbox take turns, so each reads the marks the last one stored;
 * writes of different groups do not wait on each other. A write of named groups holds the Member's
 * inbox shared and each group, in a fixed order, alone; a write of every group holds the inbox
 * alone. A decision reads its case's group early in its command, so three decisions of one person
 * on three cases, as a bulk decide sends them, no longer wait on each other's whole command.
 */
async function lockGroups(tx: Tx, me: string, keys: readonly string[] | null): Promise<void> {
  if (keys === null) return void (await lockTx(tx, "inbox", me));
  await lockTxShared(tx, "inbox", me);
  for (const key of [...new Set(keys)].sort()) await lockTx(tx, "inbox-group", `${me}:${key}`);
}

/**
 * Applies `next` to each of the Member's groups `keys` names (every group when null), stores those
 * it changed, and announces them; answers each changed group with its marks before.
 */
export async function writeStates(
  tx: Tx,
  scope: Scope,
  keys: readonly string[] | null,
  next: (group: Group) => Marks | undefined,
): Promise<InboxGroupState[]> {
  const me = scope.actorId;
  await lockGroups(tx, me, keys);
  const changed = (await groupsOf(tx, me, scope.now, keys)).flatMap((g): [Group, Marks][] => {
    const after = next(g);
    return after && !same(g.marks, after) ? [[g, after]] : [];
  });
  if (changed.length === 0) return [];
  await store(tx, scope, me, changed);
  const event = inboxChanged(
    me,
    changed.map(([g]) => g.group_key),
  );
  if (scope.emit) scope.emit([event]);
  else await writeEvents(tx, scope, [event]);
  return changed.map(([g, after]) => stateOf(g.group_key, g.marks, after));
}

/** The kinds a viewing of the case does not read: what asks the reader to act, and the System's. */
const important = [...urgent, "reminder", "self_reminder", "job_failed", "checks_ceiling_raised"];

/**
 * Marks the Member's group of a case read through `through`, now unless a viewing names an earlier
 * instant (ADR 0012), as viewing the case reads it; but, as Linear's
 * `markNonImportantNotificationsAsRead` spares SLA, reminder, and urgent notices, it leaves a group
 * that holds an unread overdue deadline, reminder, Return, or System notice to be read in the inbox.
 */
export async function readCaseGroup(
  tx: Tx,
  scope: Scope,
  caseId: string,
  options: { sparing: boolean; through?: Date },
): Promise<void> {
  const key = `case:${caseId}`;
  if (options.sparing) {
    const held = await rows<{ id: string }>(
      tx,
      sql`SELECT n.id FROM notifications n
            LEFT JOIN inbox_states s ON s.actor_id = n.actor_id AND s.group_key = ${key}
           WHERE n.actor_id = ${scope.actorId} AND n.case_id = ${caseId} AND n.kind = ANY(${textArray(important)})
             AND ${groupKeyOf} = ${key}
             AND n.created_at > COALESCE(s.read_through, '-infinity') AND n.created_at > COALESCE(s.done_through, '-infinity')
           LIMIT 1`,
    );
    if (held.length > 0) return;
  }
  await writeStates(tx, scope, [key], (g) => ({
    ...g.marks,
    read_through: later(g.marks.read_through, options.through ?? scope.now),
  }));
}

/**
 * After the Member decided on the case: its group is Done through its newest notice when nothing
 * on the case still asks them (`stillAsked` false), as Linear marks an issue's notifications read
 * once you act on it (wave 7, daily walkthrough D-12); otherwise, or while it holds an unread
 * mention, reply, or Return, which a decision may not answer, it is only read, so another ask on
 * the same case keeps its row (review B2). Both are decided from one read of the group, the one
 * whose newest notice the marks move to, under the group's lock, so a word that committed after
 * that read is newer than the marks (review R2-S3); one written meanwhile waits for the lock and is
 * then dated after them (`createNotices`). A later notice reopens a Done group with only itself.
 */
export async function doneCaseGroup(
  tx: Tx,
  scope: Scope,
  caseId: string,
  stillAsked: boolean,
): Promise<"done" | "read"> {
  let outcome: "done" | "read" = "read";
  await writeStates(tx, scope, [`case:${caseId}`], (g) => {
    if (stillAsked || g.addressed_unread) {
      outcome = "read";
      return { ...g.marks, read_through: later(g.marks.read_through, scope.now) };
    }
    outcome = "done";
    return {
      ...g.marks,
      read_through: later(g.marks.read_through, g.newest),
      done_through: later(g.marks.done_through, g.newest),
    };
  });
  return outcome;
}
