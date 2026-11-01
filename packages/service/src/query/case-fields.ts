import {
  actorOfValue,
  builtInFields,
  type QueryField,
  type QueryOperator,
  roleOfValue,
} from "@ofrecord/schemas/query";
import { isRowId } from "@ofrecord/schemas/uuid";
import { type SQL, sql } from "drizzle-orm";
import { caseDeliveryFailed, caseOverdue, requirementToWork } from "../cases/case-predicates.ts";
import { asksAnyone, uuid, waitingOn } from "../cases/eligibility.ts";
import { assignmentOpenAt as openAt } from "../cases/rows.ts";
import { starterOf } from "../cases/starter.ts";
import { unattendedAt } from "../cases/unattended-at.ts";
import { followedCases } from "../notifications/follow.ts";
import { archivedAt } from "../records/display-name.ts";
import { textArray } from "../sql.ts";
import { inForce } from "./attributes.ts";
import type { QueryEnv, QueryTime, SqlField } from "./compile.ts";

/**
 * A Case's built-in fields as SQL over Case `c` (docs/api-surface.md, The case query), each read
 * now from the projections, or as of an earlier instant from the history: the last entry at or
 * before it gives the Process version, the Milestones, and each Requirement's status, as
 * `get-case` with `as_of` reads them (`historyCutAt`).
 */

const at = (env: QueryTime) => sql`${env.at}::timestamptz`;

/** The last history entry's `column` at the query's instant. */
const lastAt = (env: QueryTime, column: SQL) =>
  sql`(SELECT ${column} FROM case_history h WHERE h.case_id = c.id${env.asOf ? sql` AND h.occurred_at <= ${at(env)}` : sql``} ORDER BY h.sequence DESC LIMIT 1)`;

/** Whether Case `c` had ended by the query's instant. */
export const endedAt = (env: QueryTime) =>
  env.asOf
    ? sql`(c.ended_at IS NOT NULL AND c.ended_at <= ${at(env)})`
    : sql`(c.final_state IS NOT NULL)`;

const milestonesAt = (env: QueryTime) =>
  sql`COALESCE(${lastAt(env, sql`h.milestones_after`)}, '{}')`;
/**
 * The ids of Case `c`'s active Stages at the query's instant, as the engine decided them: now the
 * row's `stage_ids`; as of an earlier instant, the last entry's `stages_after`, read from `stored`
 * when the query joins that entry already.
 */
export const stagesAt = (env: QueryTime, stored = lastAt(env, sql`h.stages_after`)) =>
  env.asOf ? sql`COALESCE(${stored}, '{}')` : sql`c.stage_ids`;
const versionAt = (env: QueryTime) =>
  env.asOf
    ? sql`COALESCE(${lastAt(env, sql`h.process_version_id`)}, c.process_version_id)`
    : sql`c.process_version_id`;

/**
 * Whether case Requirement `r` of Case `c` was still to be worked at the query's instant, as the
 * evaluation reads one: open or awaiting reconfirmation now (`requirementToWork`); open, blocked, or
 * needing reconfirmation in the last entry's statuses before.
 */
export const requirementOpenAt = (env: QueryTime, r = sql`r`) =>
  env.asOf
    ? sql`(${statusAt(env, r)}) IN ('open', 'blocked', 'needs_reconfirmation')`
    : requirementToWork(r);

/**
 * Whether case Requirement `r`'s deadline was paused at the query's instant, by a Return still
 * waiting (owner decision 2026-10-21): a pause running now that began by then. A pause that ended
 * before now has already moved `due_at` later, which a read as of an earlier instant cannot undo,
 * so such a read compares with the moved deadline; the engine's own read as of an instant
 * (`get-case` with `as_of`, the Audit package) counts it exactly.
 */
export const deadlinePausedAt = (env: QueryTime, r = sql`r`) =>
  env.asOf
    ? sql`(${r}.paused_at IS NOT NULL AND ${r}.paused_at <= ${at(env)})`
    : sql`(${r}.paused_at IS NOT NULL)`;

/**
 * How a running deadline `due` stands at the query's instant (design 3.4), one rule for a
 * Requirement's timeliness and a Case's: none, paused, past, within a day, within a week, or later.
 */
export const dueTimeliness = (env: QueryTime, due: SQL, paused: SQL) =>
  sql`(CASE WHEN ${due} IS NULL THEN 'no_due' WHEN ${paused} THEN 'not_due'
            WHEN ${due} < ${at(env)} THEN 'overdue'
            WHEN ${due} <= ${at(env)} + interval '1 day' THEN 'due_within_day'
            WHEN ${due} <= ${at(env)} + interval '7 days' THEN 'due_within_week'
            ELSE 'not_due' END)`;

/** Case Requirement `r`'s status in the last entry at the query's instant. */
export const statusAt = (env: QueryTime, r = sql`r`) =>
  sql`${lastAt(env, sql`h.requirement_statuses_after`)} ->> ${r}.requirement_id`;

/** Whether Assignment `a` was open at the query's instant, as an as-of read of a Case says. */
export const assignmentOpenAt = (env: QueryTime) =>
  env.asOf ? openAt(at(env)) : sql`a.status = 'open'`;

/** Whether Case `c` was overdue at the query's instant: open, with a Requirement to work past due. */
export const overdueAt = (env: QueryTime) =>
  env.asOf
    ? sql`(NOT ${endedAt(env)} AND EXISTS (SELECT 1 FROM case_requirements r WHERE r.case_id = c.id AND ${requirementOpenAt(env)} AND NOT ${deadlinePausedAt(env)} AND r.due_at < ${at(env)}))`
    : caseOverdue(env.at);

/** The Case's state at the query's instant: active, or how it ended. */
const stateAt = (env: QueryTime) =>
  env.asOf
    ? sql`(CASE WHEN ${endedAt(env)} THEN c.final_state ELSE 'active' END)`
    : sql`COALESCE(c.final_state, 'active')`;

const yesNo =
  (predicate: (env: QueryEnv) => SQL) => (_op: QueryOperator, value: unknown, env: QueryEnv) =>
    sql`${predicate(env)} = ${value === true}`;

/** Of a list, "any of" as OR and "includes all of" as AND of one test per value; "is empty" its own. */
function perValue(
  test: (value: string, env: QueryEnv) => SQL,
  empty: (env: QueryEnv) => SQL,
): NonNullable<SqlField["custom"]> {
  return (op, value, env) => {
    if (op === "is_empty") return empty(env);
    const list = (value as string[]).map((v) => (v === "me" ? env.me : v));
    return sql`(${sql.join(
      list.map((v) => test(v, env)),
      op === "includes_all" ? sql` AND ` : sql` OR `,
    )})`;
  };
}

/** The Cases that name a Record in a value of an Attribute not archived, in force at the instant. */
const naming = (recordId: string, env: QueryEnv) => {
  // Not archived at the query's instant, by its archive periods (re-check minor 1), or now.
  const live = env.asOf
    ? sql`${archivedAt(sql`ad`, at(env))} IS NULL`
    : sql`ad.archived_at IS NULL`;
  const values = sql`FROM attribute_values v JOIN attributes ad ON ad.id = v.attribute_id AND ${live} WHERE ${inForce(env)} AND v.reference_record_id = ${uuid(recordId)}`;
  return sql`(c.record_id = ${uuid(recordId)} OR c.id IN (SELECT v.case_id ${values}) OR c.record_id IN (SELECT v.record_id ${values}))`;
};

/**
 * The Case's context linked at the query's instant (ADR 0014, section 7), read from `case_context`
 * under the session's own row policies: what a person or a rule linked, or a suggestion a person
 * took, and not unlinked by then.
 */
const linkedAt = (env: QueryTime) =>
  sql`x.case_id = c.id AND (x.linked_by <> 'suggestion' OR x.confirmed_at IS NOT NULL)${
    env.asOf
      ? sql` AND COALESCE(x.confirmed_at, x.linked_at) <= ${at(env)} AND (x.unlinked_at IS NULL OR x.unlinked_at > ${at(env)})`
      : sql` AND x.unlinked_at IS NULL`
  }`;

/**
 * Whether open Assignment `a` of Case `c` is one a value of Waiting on names (wave 7, RL-4): a
 * Role's pool that asks anyone (`role:<name>`), the same pools the case list groups under "Finance
 * role"; a person it names (`actor:<id>`), the group "Ada Approver"; or, by a person's id, any that
 * waits on them, pools that ask them included, as `assignee_actor_id` has always read it.
 */
export function waitsOnValue(value: string): SQL {
  const role = roleOfValue(value);
  if (role !== null)
    return sql`(a.assignee_actor_id IS NULL AND a.assignee_role = ${role} AND ${asksAnyone})`;
  const actor = actorOfValue(value);
  if (actor !== null) return sql`a.assignee_actor_id = ${uuid(actor)}`;
  // A value that is no row's id matches none, so it is left out rather than cast.
  return isRowId(value) ? waitingOn(uuid(value)) : sql`false`;
}

/**
 * Whom open Assignment `a` waits on as one key of a slice (wave 7, RL-11): the Role's pool or
 * the person it names, as `waitsOnValue` reads them back, so a bar drills into exactly its rows.
 */
export const waitedOnKey = sql`(CASE WHEN a.assignee_actor_id IS NULL THEN 'role:' || a.assignee_role ELSE 'actor:' || a.assignee_actor_id::text END)`;

const sqlOf: Record<string, Omit<SqlField, keyof QueryField>> = {
  process: { column: () => sql`c.process_id::text`, uuid: () => sql`c.process_id` },
  process_version: { column: (env) => sql`${versionAt(env)}::text`, uuid: versionAt },
  state: {
    // The value an Insight slices by (wave 6); a filter is answered by `custom`.
    column: stateAt,
    custom: (op, value, env) => {
      if (op === "is_empty") return sql`false`;
      const list = value as string[];
      // Active alone now is the partial index of open Cases.
      if (!env.asOf && list.length === 1 && list[0] === "active") return sql`c.final_state IS NULL`;
      return sql`${stateAt(env)} = ANY(${textArray(list)})`;
    },
  },
  stage: {
    valueSet: (env) => ({
      from: sql`FROM unnest(${stagesAt(env)}) AS st(id) WHERE true`,
      value: sql`st.id`,
    }),
  },
  open_requirement: {
    valueSet: (env) => ({
      from: sql`FROM case_requirements r WHERE r.case_id = c.id AND ${requirementOpenAt(env)} AND NOT ${endedAt(env)}`,
      value: sql`r.requirement_id`,
    }),
  },
  milestone: {
    valueSet: (env) => ({
      from: sql`FROM unnest(${milestonesAt(env)}) AS m(id) WHERE true`,
      value: sql`m.id`,
    }),
  },
  waiting_on: {
    custom: perValue(
      (value, env) =>
        sql`EXISTS (SELECT 1 FROM assignments a WHERE a.case_id = c.id AND ${assignmentOpenAt(env)} AND ${waitsOnValue(value)})`,
      (env) =>
        sql`NOT EXISTS (SELECT 1 FROM assignments a WHERE a.case_id = c.id AND ${assignmentOpenAt(env)})`,
    ),
    // What an Insight slices by: each pool that asks anyone and each person named (RL-11).
    valueSet: (env) => ({
      from: sql`FROM assignments a WHERE a.case_id = c.id AND ${assignmentOpenAt(env)} AND ${asksAnyone}`,
      value: waitedOnKey,
    }),
  },
  overdue: { column: overdueAt, custom: yesNo(overdueAt), clock: true },
  delivery_failed: { custom: yesNo(() => caseDeliveryFailed) },
  // The engine's stored verdict at the list's instant (CL-1), the mark's, the View's and the count's.
  no_one_able: {
    custom: yesNo(
      (env) =>
        sql`EXISTS (SELECT 1 FROM case_requirements cr WHERE cr.case_id = c.id AND ${unattendedAt(env.asOf ? env.at : undefined)})`,
    ),
  },
  started_by: { column: () => sql`${starterOf(sql`c`)}::text`, uuid: () => starterOf(sql`c`) },
  following: { custom: yesNo((env) => sql`(c.id IN ${followedCases(env.me)})`) },
  record: { column: () => sql`c.record_id::text`, uuid: () => sql`c.record_id` },
  party: { custom: perValue(naming, () => sql`false`) },
  context: {
    valueSet: (env) => ({
      from: sql`FROM case_context x WHERE ${linkedAt(env)}`,
      value: sql`(x.source || '.' || x.kind)`,
    }),
  },
  context_from: {
    custom: perValue(
      (party, env) =>
        sql`EXISTS (SELECT 1 FROM case_context x WHERE ${linkedAt(env)} AND x.author_party_id = ${uuid(party)})`,
      (env) =>
        sql`NOT EXISTS (SELECT 1 FROM case_context x WHERE ${linkedAt(env)} AND x.author_party_id IS NOT NULL)`,
    ),
  },
  number: { column: () => sql`c.number` },
  title: { column: () => sql`c.title` },
  started: { column: () => sql`c.started_at` },
  finished: {
    column: (env) =>
      env.asOf ? sql`(CASE WHEN ${endedAt(env)} THEN c.ended_at END)` : sql`c.ended_at`,
  },
  updated: {
    column: (env) =>
      env.asOf
        ? sql`(SELECT max(h.occurred_at) FROM case_history h WHERE h.case_id = c.id AND h.occurred_at <= ${at(env)})`
        : sql`c.updated_at`,
  },
};

/** A Case's built-in fields with their SQL. */
export const caseFields: SqlField[] = builtInFields.cases.map((f) => ({
  ...f,
  ...(sqlOf[f.key] as Omit<SqlField, keyof QueryField>),
}));
