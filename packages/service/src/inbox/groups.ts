import { inboxNoticeKinds } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { textArray } from "../sql.ts";
import { urgent } from "./rank.ts";

/**
 * The inbox's groups (ADR 0012): the caller's notices of the kinds it lists, one group per case,
 * the automatic reminders together, and their own state of each. Every fragment reads as the
 * session's Actor, whose own notices and state row-level security shows, and only on a case they
 * still read.
 */

/**
 * A notice's group (ADR 0012, amended wave 7, IW-2): every automatic reminder of the person's in
 * one, `reminders:<actor id>`, since each repeats what My work already lists; else its case's, or
 * its own when it names none. A reminder a person sent by hand names them, as a mention does, and
 * stays with its case. A caller pinned to 2026-10-11 never sees the reminders' key (the API's
 * change module of 2026-10-21, `api-changes.ts`).
 */
const groupKeyOf = sql`CASE WHEN n.kind = 'reminder' AND NOT (n.detail ? 'by_actor_id') THEN 'reminders:' || n.actor_id
  WHEN n.case_id IS NOT NULL THEN 'case:' || n.case_id ELSE 'notice:' || n.id END`;

/** The automatic reminders' group of a person. */
export const remindersKey = (actorId: string) => `reminders:${actorId}`;

/** `groupKeyOf` for a notice in hand, as the event announcing it names its group. */
export const groupKeyOfNotice = (n: {
  id: string;
  kind: string;
  actor_id: string;
  case_id: string | null;
  detail?: Record<string, unknown> | null;
}): string => {
  if (n.kind === "reminder" && !(n.detail && "by_actor_id" in n.detail))
    return remindersKey(n.actor_id);
  return n.case_id ? `case:${n.case_id}` : `notice:${n.id}`;
};

/**
 * The kinds held for an Undo window (wave 7, review B1 and R2-S1): listed only once the window
 * has passed, at that instant, so a news Undo withdraws is never shown; withdrawn, or dropped at
 * send as no longer standing (`closed`), never.
 */
export const heldForUndo = ["delegation_ended"] as const;

/** The caller's notices the inbox lists, as a table: each with who caused it and its group. */
export const mine = (me: string, now: Date): SQL =>
  sql`(SELECT n.id, n.kind, n.case_id, n.project_id, n.assignment_id, n.detail,
              CASE WHEN n.kind = ANY(${textArray([...heldForUndo])}) THEN n.send_after ELSE n.created_at END AS created_at,
              COALESCE((n.detail->>'by_actor_id')::uuid, n.created_by_actor_id) AS by_actor_id,
              ${groupKeyOf} AS group_key
         FROM notifications n
        WHERE n.actor_id = ${me} AND n.kind = ANY(${textArray([...inboxNoticeKinds])})
          -- An export's notice joined the inbox saying what was exported (second review S3); one
          -- stored before, of an organization's or an audit log's export, stays out of it.
          AND (n.kind <> 'export_ready' OR n.detail ? 'said')
          AND n.drop_reason IS DISTINCT FROM 'withdrawn'
          AND (n.kind <> ALL(${textArray([...heldForUndo])})
               OR (n.send_after <= ${now} AND n.drop_reason IS DISTINCT FROM 'closed')))`;

/** The kinds a viewing of the case does not read: what asks the reader to act, and the System's. */
const important = [...urgent, "reminder", "self_reminder", "job_failed", "checks_ceiling_raised"];

/** What someone said to the reader, which deciding does not answer (wave 7, review B2). */
export const addressedKinds = ["mentioned", "replied", "returned"] as const;

/**
 * One row per group of the caller's notices, as table `g`, with their state of it: `done` when
 * every notice is at or before the Done mark; `unread` when one after it is newer than the read
 * mark; `snoozed` while the snooze stands and no notice is newer than it; and `moved`, when it
 * last came into the inbox: its newest notice, or the end of a snooze no newer notice woke. `kinds` and `bys` are of the notices still shown.
 */
export const inboxGroups = (me: string, now: Date): SQL =>
  sql`(SELECT g.*, s.snoozed_until, s.snoozed_at, s.unsnoozed_at, s.read_through, s.done_through, s.marked_unread_at,
              COALESCE(s.snoozed_until > ${now} AND g.newest <= s.snoozed_at, false) AS snoozed,
              GREATEST(g.newest, COALESCE(s.unsnoozed_at, CASE WHEN s.snoozed_until <= ${now} AND g.newest <= s.snoozed_at THEN s.snoozed_until END)) AS moved
         FROM (
           SELECT m.group_key,
                  CASE WHEN m.group_key LIKE 'case:%' THEN (array_agg(m.case_id))[1] END AS case_id,
                  CASE WHEN m.group_key LIKE 'case:%' THEN (array_agg(m.project_id))[1] END AS project_id,
                  max(m.created_at) AS newest,
                  bool_and(m.created_at <= COALESCE(t.done_through, '-infinity')) AS done,
                  COALESCE(bool_or(m.created_at > COALESCE(t.done_through, '-infinity') AND m.created_at > COALESCE(t.read_through, '-infinity')), false) AS unread,
                  COALESCE(bool_or(m.kind = ANY(${textArray(important)}) AND m.created_at > COALESCE(t.done_through, '-infinity') AND m.created_at > COALESCE(t.read_through, '-infinity')), false) AS important_unread,
                  COALESCE(bool_or(m.kind = ANY(${textArray([...addressedKinds])}) AND m.created_at > COALESCE(t.done_through, '-infinity') AND m.created_at > COALESCE(t.read_through, '-infinity')), false) AS addressed_unread,
                  array_agg(DISTINCT m.kind) FILTER (WHERE m.created_at > COALESCE(t.done_through, '-infinity')) AS kinds,
                  array_agg(DISTINCT m.by_actor_id) FILTER (WHERE m.created_at > COALESCE(t.done_through, '-infinity')) AS bys
             FROM ${mine(me, now)} m
             LEFT JOIN inbox_states t ON t.actor_id = ${me} AND t.group_key = m.group_key
            GROUP BY m.group_key) g
         LEFT JOIN inbox_states s ON s.actor_id = ${me} AND s.group_key = g.group_key)`;

/** A group as `inboxGroups` reads it. */
export interface GroupRow {
  group_key: string;
  case_id: string | null;
  project_id: string | null;
  newest: Date;
  done: boolean;
  unread: boolean;
  /** An unread mention, reply, or Return, read in the same statement as `newest` (review R2-S3). */
  addressed_unread: boolean;
  /** An unread notice a viewing does not read (`readCaseGroup`), read with the marks (R3-N5). */
  important_unread: boolean;
  snoozed: boolean;
  moved: Date;
  snoozed_until: Date | null;
  snoozed_at: Date | null;
  unsnoozed_at: Date | null;
  read_through: Date | null;
  done_through: Date | null;
  marked_unread_at: Date | null;
}
