import { builtInFields, type QueryField, type QuerySubject } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import { uuid, waitingOn } from "../cases/eligibility.ts";
import { displayNameOf } from "../records/display-name.ts";
import { uuidArray } from "../sql.ts";
import { assignmentOpenAt, caseFields, statusAt } from "./case-fields.ts";
import type { QueryTime, SqlField } from "./compile.ts";
import { evidenceState } from "./evidence.ts";

/**
 * The built-in fields of Requirements, Decisions, and Records as SQL (docs/api-surface.md, The
 * case query). A Requirement row is case Requirement `cr` of Case `c`; a Decision row is Decision
 * `d` on case Requirement `cr` of Case `c`; a Record row is `records`. A Requirement's or a
 * Decision's `case` field is a Case filter over its `c`, compiled with the Case's own fields.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const at = (env: QueryTime) => sql`${env.at}::timestamptz`;

/** When case Requirement `cr` closed, by the query's instant; null while it was still open. */
const closedAt = (env: QueryTime) => {
  const closed = sql`(SELECT h.occurred_at FROM case_history h WHERE h.id = cr.closed_by_history_id)`;
  return env.asOf ? sql`(CASE WHEN ${closed} <= ${at(env)} THEN ${closed} END)` : closed;
};

/**
 * Whether case Requirement `cr`'s deadline was paused at the query's instant, by a Return still
 * waiting (owner decision 2026-10-21): a pause running now that began by then. A pause that ended
 * before now has already moved `due_at` later, which a read as of an earlier instant cannot undo,
 * so such a read compares with the moved deadline; the engine's own read as of an instant
 * (`get-case` with `as_of`, the Audit package) counts it exactly.
 */
const pausedAt = (env: QueryTime, r = sql`cr`) =>
  env.asOf
    ? sql`(${r}.paused_at IS NOT NULL AND ${r}.paused_at <= ${at(env)})`
    : sql`(${r}.paused_at IS NOT NULL)`;

/** How case Requirement `cr` stands against its due time at the query's instant (design 3.4). */
const timeliness = (env: QueryTime) =>
  sql`(CASE WHEN cr.due_at IS NULL THEN 'no_due'
            WHEN ${closedAt(env)} IS NOT NULL THEN CASE WHEN ${closedAt(env)} <= cr.due_at THEN 'on_time' ELSE 'late' END
            WHEN ${pausedAt(env)} THEN 'not_due'
            WHEN cr.due_at < ${at(env)} THEN 'overdue'
            WHEN cr.due_at <= ${at(env)} + interval '1 day' THEN 'due_within_day'
            WHEN cr.due_at <= ${at(env)} + interval '7 days' THEN 'due_within_week'
            ELSE 'not_due' END)`;

const column = (expression: SQL) => ({ column: () => expression });

type FieldSql = Omit<SqlField, keyof QueryField>;

const requirementSql: Record<string, FieldSql> = {
  requirement: column(sql`cr.requirement_id`),
  requirement_kind: column(sql`cr.kind`),
  // As the last history entry says it, now as at an earlier instant: the projection stores a
  // blocked requirement as open, and leaves one open when its case ends (ended, in the glossary).
  status: { column: (env) => sql`COALESCE((${statusAt(env, sql`cr`)}), cr.status)` },
  process: column(sql`c.process_id::text`),
  opened: column(sql`cr.opened_at`),
  due: column(sql`cr.due_at`),
  closed: { column: closedAt },
  timeliness: { column: timeliness },
  waiting_on: {
    custom: (op, value, env) => {
      const open = sql`FROM assignments a WHERE a.case_requirement_id = cr.id AND ${assignmentOpenAt(env)}`;
      if (op === "is_empty") return sql`NOT EXISTS (SELECT 1 ${open})`;
      const list = (value as string[]).map((v) => (v === "me" ? env.me : v));
      return sql`(${sql.join(
        list.map((v) => sql`EXISTS (SELECT 1 ${open} AND ${waitingOn(uuid(v))})`),
        op === "includes_all" ? sql` AND ` : sql` OR `,
      )})`;
    },
  },
  case: { nested: "cases" },
};

const decisionSql: Record<string, FieldSql> = {
  outcome: column(sql`d.outcome`),
  effect: column(sql`d.effect`),
  requirement: column(sql`cr.requirement_id`),
  process: column(sql`c.process_id::text`),
  decided_by: column(sql`d.actor_id::text`),
  on_behalf_of: column(sql`d.on_behalf_of_actor_id::text`),
  decided: column(sql`d.occurred_at`),
  how_identified: column(sql`d.identification_method`),
  channel: column(sql`d.channel`),
  authority: column(sql`d.authority`),
  evidence: column(evidenceState()),
  // Over the array itself, so the GIN index on it answers; a value that is no id matches nothing.
  policy_version: {
    custom: (op, value) => {
      if (op === "is_empty") return sql`cardinality(d.policy_version_ids) = 0`;
      const ids = uuidArray((value as string[]).filter((v) => UUID.test(v)));
      return op === "includes_all"
        ? sql`d.policy_version_ids @> ${ids}`
        : sql`d.policy_version_ids && ${ids}`;
    },
  },
  case: { nested: "cases" },
};

const recordSql: Record<string, FieldSql> = {
  title: { column: (env) => displayNameOf(sql`records.id`, env.asOf ? env.at : null) },
  created: column(sql`records.created_at`),
};

const withSql = (subject: QuerySubject, fieldSql: Record<string, FieldSql>): SqlField[] =>
  builtInFields[subject].map((f) => ({ ...f, ...(fieldSql[f.key] as FieldSql) }));

/** Each subject's built-in fields with their SQL. */
export const subjectFields: Record<QuerySubject, SqlField[]> = {
  cases: caseFields,
  requirements: withSql("requirements", requirementSql),
  decisions: withSql("decisions", decisionSql),
  records: withSql("records", recordSql),
};
