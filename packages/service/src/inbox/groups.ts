import { inboxNoticeKinds } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { textArray } from "../sql.ts";

/**
 * The inbox's groups (ADR 0016): the caller's notices of the kinds it lists, one group per case,
 * and their own state of each. Every fragment reads as the session's Actor, whose own notices and
 * state row-level security shows, and only on a case they still read.
 */

/** A notice's group: its case's, or its own when it names none. */
const groupKeyOf = sql`CASE WHEN n.case_id IS NOT NULL THEN 'case:' || n.case_id ELSE 'notice:' || n.id END`;

/** The caller's notices the inbox lists, as a table: each with who caused it and its group. */
export const mine = (me: string): SQL =>
  sql`(SELECT n.id, n.kind, n.case_id, n.project_id, n.assignment_id, n.detail, n.created_at,
              COALESCE((n.detail->>'by_actor_id')::uuid, n.created_by_actor_id) AS by_actor_id,
              ${groupKeyOf} AS group_key
         FROM notifications n
        WHERE n.actor_id = ${me} AND n.kind = ANY(${textArray([...inboxNoticeKinds])}))`;

/**
 * One row per group of the caller's notices, as table `g`, with their state of it: `done` when
 * every notice is at or before the Done mark; `unread` when one after it is newer than the read
 * mark; `snoozed` while the snooze stands and no notice is newer than it; and `moved`, when it
 * last came into the inbox: its newest notice, or the end of a snooze no newer notice woke. `kinds` and `bys` are of the notices still shown.
 */
export const inboxGroups = (me: string, now: Date): SQL =>
  sql`(SELECT g.*, s.snoozed_until, s.read_through, s.done_through, s.marked_unread_at,
              COALESCE(s.snoozed_until > ${now} AND g.newest <= s.snoozed_at, false) AS snoozed,
              GREATEST(g.newest, COALESCE(s.unsnoozed_at, CASE WHEN s.snoozed_until <= ${now} AND g.newest <= s.snoozed_at THEN s.snoozed_until END)) AS moved
         FROM (
           SELECT m.group_key, (array_agg(m.case_id))[1] AS case_id, (array_agg(m.project_id))[1] AS project_id,
                  max(m.created_at) AS newest,
                  bool_and(m.created_at <= COALESCE(t.done_through, '-infinity')) AS done,
                  COALESCE(bool_or(m.created_at > COALESCE(t.done_through, '-infinity') AND m.created_at > COALESCE(t.read_through, '-infinity')), false) AS unread,
                  array_agg(DISTINCT m.kind) FILTER (WHERE m.created_at > COALESCE(t.done_through, '-infinity')) AS kinds,
                  array_agg(DISTINCT m.by_actor_id) FILTER (WHERE m.created_at > COALESCE(t.done_through, '-infinity')) AS bys
             FROM ${mine(me)} m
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
  snoozed: boolean;
  moved: Date;
  snoozed_until: Date | null;
  read_through: Date | null;
  done_through: Date | null;
  marked_unread_at: Date | null;
}
