import { caseStates, caseTimeliness } from "@ofrecord/schemas/lists";
import { attributeRef } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import { invalid, ServiceError } from "../errors.ts";
import { idKey, instantKey, type KeysetSort, type SortKey, textKey } from "../pagination.ts";
import { inForce, type QueryAttribute } from "../query/attributes.ts";
import { assignmentOpenAt, endedAt, requirementOpenAt } from "../query/case-fields.ts";
import type { QueryTime } from "../query/compile.ts";
import type { QueryCatalog } from "../query/index.ts";
import { displayNameOf } from "../records/display-name.ts";
import { optionsOf } from "../records/values.ts";
import { jsonb, textArray } from "../sql.ts";
import { asksAnyone } from "./eligibility.ts";
import { unattendedAt } from "./unattended-at.ts";

/**
 * How `list-cases` orders and groups its rows (docs/api-surface.md, `list-cases`; design 4.2): a
 * grouping and a sub-grouping, each contiguous across pages, then the order, the Case number last
 * so the keyset is unique in the Project. Every key is read at the list's instant and is never
 * null, so a Case with no value sorts last in its order and groups under an empty key.
 */

/** The highest code point: what an empty text key sorts as, so it comes last. */
const LAST_TEXT = sql`chr(1114111)`;

/**
 * A group: its key and name as the counts name it, and the keys it heads each page with. A grouping
 * by a field of several values joins them (`join`), so a Case is a row in each of its groups
 * (`many`), as Linear shows an issue under each of its labels.
 */
interface Grouping {
  key: SQL;
  name: SQL;
  keys: SortKey[];
  join?: SQL;
  many?: boolean;
}

/** The keys of a heading by name, its name and then its id, both ascending. */
export const nameKeys = (name: SQL, id: SQL): SortKey[] => [
  textKey(name, "asc"),
  { ...idKey(id, "asc"), cursor: { text: sql`${id}::text` } },
];

/** A whole-number rank, ascending. */
const rankKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`${column}::text` },
  parse: (v) => (/^\d{1,6}$/.test(v) ? sql`${Number(v)}::int` : null),
  direction: "asc",
});

/** A name heading a group, ascending, an empty one last, then its key. */
const namedGroup = (key: SQL, name: SQL): Grouping => ({
  key: sql`COALESCE(${key}, '')`,
  name: sql`COALESCE(${name}, '')`,
  keys: [
    textKey(sql`COALESCE(${name}, ${LAST_TEXT})`, "asc"),
    textKey(sql`COALESCE(${key}, '')`, "asc"),
  ],
});

/** A closed list's value as its rank in the list, a value outside it last. */
const rankedGroup = (key: SQL, order: readonly string[], names: SQL): Grouping => ({
  key: sql`COALESCE(${key}, '')`,
  name: names,
  keys: [
    rankKey(sql`COALESCE(array_position(${textArray([...order])}, ${key}), ${order.length + 1})`),
  ],
});

/** Every active Stage of Case `c` at the list's instant, one row each, by definition order, as `alias`. */
const everyStage = (time: QueryTime, alias: SQL) =>
  sql`LEFT JOIN LATERAL (SELECT st.stage->>'id' AS key, st.stage->>'name' AS name
        FROM process_versions pv, jsonb_array_elements(COALESCE(pv.definition->'stages', '[]'::jsonb)) WITH ORDINALITY AS st(stage, n)
        WHERE pv.id = ${time.asOf ? sql`COALESCE(last.process_version_id, c.process_version_id)` : sql`c.process_version_id`} AND NOT ${endedAt(time)}
          AND (st.stage->>'entersWhen' IS NULL OR (st.stage->>'entersWhen') = ANY(COALESCE(last.milestones_after, '{}')))
          AND NOT COALESCE((st.stage->>'completesAt') = ANY(COALESCE(last.milestones_after, '{}')), false)) ${alias} ON true`;

/**
 * Whom Case `c` waits on at the list's instant, one row each, as `alias` (CL-4): each Role a pool
 * that asks someone waits on ("Approver role", rank 0), each person an open Assignment names (rank
 * 1, by name), and "No one can act" while the engine's stored verdict says a requirement asks no one
 * (rank 2), as Linear groups by assignee. A Case waiting on no one is in no group, its key empty.
 */
const everyWaitedOn = (time: QueryTime, alias: SQL) =>
  sql`LEFT JOIN LATERAL (SELECT DISTINCT w.key, w.name, w.rank FROM (
        SELECT CASE WHEN a.assignee_actor_id IS NULL THEN 'role:' || a.assignee_role ELSE 'actor:' || a.assignee_actor_id::text END AS key,
               CASE WHEN a.assignee_actor_id IS NULL THEN a.assignee_role || ' role'
                    ELSE (SELECT ac.display_name FROM actors ac WHERE ac.id = a.assignee_actor_id) END AS name,
               CASE WHEN a.assignee_actor_id IS NULL THEN 0 ELSE 1 END AS rank
          FROM assignments a WHERE a.case_id = c.id AND NOT ${endedAt(time)} AND ${assignmentOpenAt(time)} AND ${asksAnyone}
        UNION ALL
        SELECT 'none', 'No one can act', 2
         WHERE NOT ${endedAt(time)} AND EXISTS (SELECT 1 FROM case_requirements cr WHERE cr.case_id = c.id
                 AND ${unattendedAt(time.asOf ? time.at : undefined)})) w) ${alias} ON true`;

/** The soonest due time of a Requirement still to be worked at the list's instant. */
const soonestDue = (time: QueryTime) =>
  sql`(SELECT min(r.due_at) FROM case_requirements r WHERE r.case_id = c.id AND ${requirementOpenAt(time)} AND NOT ${endedAt(time)})`;

/** When the longest-waiting Requirement still to be worked opened. */
const oldestOpen = (time: QueryTime) =>
  sql`(SELECT min(r.opened_at) FROM case_requirements r WHERE r.case_id = c.id AND ${requirementOpenAt(time)} AND NOT ${endedAt(time)})`;

/** A Case's timeliness at the list's instant, by its soonest due open Requirement (design 3.4). */
const timelinessOf = (time: QueryTime) => {
  const due = soonestDue(time);
  const at = sql`${time.at}::timestamptz`;
  return sql`(CASE WHEN ${due} IS NULL THEN 'no_due' WHEN ${due} < ${at} THEN 'overdue'
                   WHEN ${due} <= ${at} + interval '1 day' THEN 'due_within_day'
                   WHEN ${due} <= ${at} + interval '7 days' THEN 'due_within_week' ELSE 'not_due' END)`;
};

const stateOf = (time: QueryTime) =>
  time.asOf
    ? sql`(CASE WHEN ${endedAt(time)} THEN c.final_state ELSE 'active' END)`
    : sql`COALESCE(c.final_state, 'active')`;

/**
 * The one value an Attribute holds at the list's instant, as `part`: for Case `c`, or, where
 * `record` names one, for that Record (the records list's own rows).
 */
const oneValue = (a: QueryAttribute, time: QueryTime, part: SQL, record = sql`c.record_id`) => {
  const holder = a.owner_kind === "object" ? sql`v.record_id = ${record}` : sql`v.case_id = c.id`;
  return sql`(SELECT ${part} FROM attribute_values v WHERE v.attribute_id = ${a.id}::uuid AND ${holder} AND ${inForce(time)} ORDER BY v.ordinal LIMIT 1)`;
};

const refuse = (path: string, message: string) => invalid(message, [{ path: [path], message }]);

/** The Attribute a key names, refusing one the list cannot group or order by. */
function attributeOf(catalog: QueryCatalog, key: string | undefined, path: string): QueryAttribute {
  if (key === undefined)
    throw refuse(
      path,
      `Choose the attribute to ${path === "sort_attribute" ? "order" : "group"} by.`,
    );
  const ref = attributeRef(key);
  const found = catalog.attributes.find((a) => a.id === ref);
  if (!found) throw refuse(path, "That attribute was not found.");
  if (path === "sort_attribute" && (found.is_multi_value || found.type === "multi_select"))
    throw refuse(path, `${found.name} holds several values, so the list cannot order by it.`);
  return found;
}

/** An Attribute's values of Case `c` at the list's instant, one row each, as `alias`, by `part`. */
const everyValue = (a: QueryAttribute, time: QueryTime, part: SQL, alias: SQL) => {
  const holder = a.owner_kind === "object" ? sql`v.record_id = c.record_id` : sql`v.case_id = c.id`;
  return sql`LEFT JOIN LATERAL (SELECT DISTINCT ${part} AS key FROM attribute_values v
               WHERE v.attribute_id = ${a.id}::uuid AND ${holder} AND ${inForce(time)}) ${alias} ON true`;
};

/** What a value of each type is keyed by. */
const valueParts: Partial<Record<QueryAttribute["type"], SQL>> = {
  select: sql`v.value->>'option_id'`,
  multi_select: sql`v.value->>'option_id'`,
  checkbox: sql`v.value #>> '{}'`,
  record_reference: sql`v.value->>'record_id'`,
  actor_reference: sql`v.value->>'actor_id'`,
};

/**
 * Grouping by an Attribute of a closed set: a choice in its options' order, yes before no, a Record
 * or a person by name. One of several values joins them, so a Case is in each of its groups.
 */
function attributeGrouping(
  a: QueryAttribute,
  time: QueryTime,
  path: string,
  alias: string,
): Grouping {
  const part = valueParts[a.type];
  if (!part) throw refuse(path, `${a.name} is not a set of values the list can group by.`);
  const many = a.is_multi_value || a.type === "multi_select";
  const at = sql.raw(alias);
  const key = many ? sql`${at}.key` : oneValue(a, time, part);
  const grouping = attributeGroupingBy(a, time, key);
  return many ? { ...grouping, join: everyValue(a, time, part, at), many } : grouping;
}

function attributeGroupingBy(a: QueryAttribute, time: QueryTime, key: SQL): Grouping {
  if (a.type === "select" || a.type === "multi_select") {
    const options = optionsOf(a.config);
    const labels = Object.fromEntries(options.map((o) => [o.id, o.label]));
    return rankedGroup(
      key,
      options.map((o) => o.id),
      sql`COALESCE(${jsonb(labels)} ->> ${key}, '')`,
    );
  }
  if (a.type === "checkbox")
    return rankedGroup(
      key,
      ["true", "false"],
      sql`CASE ${key} WHEN 'true' THEN 'Yes' WHEN 'false' THEN 'No' ELSE '' END`,
    );
  if (a.type === "record_reference")
    return namedGroup(key, displayNameOf(sql`(${key})::uuid`, time.asOf ? time.at : null));
  return namedGroup(key, sql`(SELECT ac.display_name FROM actors ac WHERE ac.id::text = ${key})`);
}

/** The grouping a key names, at the list's instant. */
function groupingOf(
  group: string,
  attribute: string | undefined,
  time: QueryTime,
  catalog: QueryCatalog,
  path = "group_attribute",
): Grouping | null {
  // A sub-grouping's joined values are named apart from the grouping's.
  const alias = path === "group_attribute" ? "grp" : "sub";
  switch (group) {
    case "none":
      return null;
    case "process":
      return {
        key: sql`pr.id::text`,
        name: sql`pr.name`,
        keys: nameKeys(sql`pr.name`, sql`pr.id`),
      };
    case "final_state":
      return rankedGroup(stateOf(time), caseStates, sql`''`);
    case "stage": {
      // Every active Stage: a Case in two shows in both, as Linear shows an issue under each label.
      const at = sql.raw(alias);
      return {
        ...namedGroup(sql`${at}.key`, sql`${at}.name`),
        join: everyStage(time, at),
        many: true,
      };
    }
    case "timeliness":
      return rankedGroup(timelinessOf(time), caseTimeliness, sql`''`);
    case "waiting_on": {
      // Roles, then people by name, then No one; a Case waiting on several is in each group.
      const at = sql.raw(alias);
      return {
        key: sql`COALESCE(${at}.key, '')`,
        name: sql`COALESCE(${at}.name, '')`,
        keys: [
          rankKey(sql`COALESCE(${at}.rank, 3)`),
          textKey(sql`COALESCE(${at}.name, ${LAST_TEXT})`, "asc"),
          textKey(sql`COALESCE(${at}.key, '')`, "asc"),
        ],
        join: everyWaitedOn(time, at),
        many: true,
      };
    }
    default:
      return attributeGrouping(attributeOf(catalog, attribute, path), time, path, alias);
  }
}

/** An instant key that may be null, nulls last in either direction, carried as ISO text. */
const nullableInstantKey = (column: SQL, direction: "asc" | "desc"): SortKey => {
  const filled = sql`COALESCE(${column}, ${direction === "asc" ? sql`'9999-12-31T00:00:00Z'` : sql`'0001-01-01T00:00:00Z'`}::timestamptz)`;
  return {
    column: filled,
    cursor: { text: sql`to_char(${filled} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` },
    parse: (v) =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(v) ? sql`${v}::timestamptz` : null,
  };
};

/** A number key that may be null, nulls last in either direction. */
const nullableNumberKey = (column: SQL, direction: "asc" | "desc"): SortKey => {
  const filled = sql`COALESCE(${column}, ${direction === "asc" ? sql`1e30` : sql`-1e30`}::numeric)`;
  return {
    column: filled,
    cursor: { text: sql`${filled}::text` },
    parse: (v) => (/^-?\d{1,40}(\.\d{1,40})?$/.test(v) ? sql`${v}::numeric` : null),
  };
};

/** A text key that may be null, nulls last in either direction. */
const nullableTextKey = (column: SQL, direction: "asc" | "desc"): SortKey =>
  textKey(sql`COALESCE(${column}, ${direction === "asc" ? LAST_TEXT : sql`''`})`);

/** The Case number, unique in its Project: every order's last key. */
export const numberKey: SortKey = {
  column: sql`c.number`,
  cursor: { text: sql`c.number::text` },
  parse: (v) => (/^\d{1,9}$/.test(v) ? sql`${Number(v)}::int` : null),
};

/**
 * An Attribute's value as an order: a number, an amount, a date, or a time. A records list
 * (`record`, wave 7) also orders by a text, by a choice in its options' order, by yes or no, and by
 * a reference's display name, as Attio's table sorts any column.
 */
function attributeOrder(
  a: QueryAttribute,
  time: QueryTime,
  direction: "asc" | "desc",
  record?: SQL,
): SortKey | SortKey[] {
  const value = (part: SQL) => oneValue(a, time, part, record);
  if (["number", "rating", "currency"].includes(a.type))
    return nullableNumberKey(
      value(
        sql`CASE WHEN jsonb_typeof(v.value) = 'number' THEN (v.value #>> '{}')::numeric ELSE (v.value->>'amount')::numeric END`,
      ),
      direction,
    );
  if (a.type === "date") return nullableTextKey(value(sql`v.value #>> '{}'`), direction);
  if (a.type === "timestamp")
    return nullableInstantKey(value(sql`(v.value #>> '{}')::timestamptz`), direction);
  const more = record ? recordOnlyOrder(a, time, direction, value) : null;
  if (more) return more;
  throw refuse(
    "sort_attribute",
    record
      ? `${a.name} has no order; choose a value of one text, number, amount, date, time, choice, or record.`
      : `${a.name} has no order; choose a number, an amount, a date, or a time.`,
  );
}

/** The orders a records list adds: a text, a choice, yes or no, and a reference by its name. */
function recordOnlyOrder(
  a: QueryAttribute,
  time: QueryTime,
  direction: "asc" | "desc",
  value: (part: SQL) => SQL,
): SortKey | SortKey[] | null {
  if (["text", "email", "phone"].includes(a.type)) return naturalKeys(value(sql`v.value #>> '{}'`));
  if (a.type === "checkbox")
    return nullableNumberKey(value(sql`(v.value)::boolean::int`), direction);
  if (a.type === "select") {
    const order = optionsOf(a.config).map((o) => o.id);
    return nullableNumberKey(
      value(sql`array_position(${textArray(order)}, v.value ->> 'option_id')`),
      direction,
    );
  }
  if (a.type === "record_reference")
    // The id is read first: the display name's own query binds `v` again.
    return naturalKeys(
      displayNameOf(
        sql`(${value(sql`v.value ->> 'record_id'`)})::uuid`,
        time.asOf ? time.at : null,
      ),
    );
  return null;
}

/**
 * A text in the order a person reads names (wave 7): a value first and none last, whichever way,
 * then by the root ICU collation, so case and accents sort with their letter ("Émile" before
 * "Fred"), as Attio's and Linear's lists sort names. The cursor compares in the same collation.
 */
export function naturalKeys(column: SQL): SortKey[] {
  const filled = sql`COALESCE(${column}, '')`;
  return [
    {
      column: sql`(CASE WHEN ${column} IS NULL OR ${column} = '' THEN 1 ELSE 0 END)`,
      cursor: {
        text: sql`(CASE WHEN ${column} IS NULL OR ${column} = '' THEN 1 ELSE 0 END)::text`,
      },
      parse: (v) => (/^[01]$/.test(v) ? sql`${Number(v)}::int` : null),
      direction: "asc",
    },
    {
      column: sql`${filled} COLLATE "und-x-icu"`,
      cursor: { text: filled },
      parse: (v) => (v.includes("\0") ? null : sql`${v}::text COLLATE "und-x-icu"`),
    },
  ];
}

/** A records list's order by an Attribute of Record `records.id` (wave 7). */
export const recordValueOrder = (
  catalog: QueryCatalog,
  key: string | undefined,
  time: QueryTime,
  direction: "asc" | "desc",
): SortKey[] =>
  [
    attributeOrder(attributeOf(catalog, key, "sort_attribute"), time, direction, sql`records.id`),
  ].flat();

/** The keys an order sorts by, at the list's instant. */
function orderKeys(
  input: { sort: string; sort_attribute?: string | undefined; direction: "asc" | "desc" },
  time: QueryTime,
  catalog: QueryCatalog,
): SortKey[] {
  const { sort, direction } = input;
  switch (sort) {
    case "created":
      return [numberKey];
    case "updated":
      return time.asOf
        ? [
            instantKey(
              sql`COALESCE((SELECT max(h.occurred_at) FROM case_history h WHERE h.case_id = c.id AND h.occurred_at <= ${time.at}::timestamptz), c.created_at)`,
            ),
            numberKey,
          ]
        : [instantKey(sql`c.updated_at`), idKey(sql`c.id`)];
    case "due":
      return [nullableInstantKey(soonestDue(time), direction), numberKey];
    case "waiting":
      return [nullableInstantKey(oldestOpen(time), direction), numberKey];
    default:
      return [
        attributeOrder(
          attributeOf(catalog, input.sort_attribute, "sort_attribute"),
          time,
          direction,
        ),
        numberKey,
      ].flat();
  }
}

/** A list's order and groupings: the keyset it pages on, and the groups its counts name. */
export function caseListDisplay(
  input: {
    sort: string;
    sort_attribute?: string | undefined;
    direction: "asc" | "desc";
    group: string;
    group_attribute?: string | undefined;
    sub_group?: string | undefined;
    sub_group_attribute?: string | undefined;
  },
  time: QueryTime,
  catalog: QueryCatalog,
  listName: string,
): {
  sort: KeysetSort;
  group: Grouping | null;
  subGroup: Grouping | null;
  /** The joins a grouping by a field of several values reads its rows through. */
  joins: SQL;
  /** Whether a Case may be a row in several groups. */
  many: boolean;
} {
  const group = groupingOf(input.group, input.group_attribute, time, catalog);
  if (input.sub_group !== undefined && group === null)
    throw refuse("sub_group", "Choose a grouping before a sub-grouping.");
  const same =
    input.sub_group === input.group && input.sub_group_attribute === input.group_attribute;
  const subGroup =
    input.sub_group === undefined || same
      ? null
      : groupingOf(
          input.sub_group,
          input.sub_group_attribute,
          time,
          catalog,
          "sub_group_attribute",
        );
  // The name a cursor carries: the list, its group, order, and direction, then whatever else
  // shapes the keyset, each named, so a cursor from another shape of the list is refused.
  const extra = {
    group_attribute: input.group_attribute,
    sub_group: input.sub_group,
    sub_group_attribute: input.sub_group_attribute,
    sort_attribute: input.sort_attribute,
    as_of: time.asOf ? time.at.toISOString() : undefined,
  };
  const name = [
    `${listName}:${input.group}:${input.sort}:${input.direction}`,
    ...Object.entries(extra).flatMap(([k, v]) => (v === undefined ? [] : [`${k}=${v}`])),
  ].join(":");
  return {
    group,
    subGroup,
    joins: sql.join(
      [group?.join, subGroup?.join].filter((j): j is SQL => j !== undefined),
      sql` `,
    ),
    many: !!(group?.many || subGroup?.many),
    sort: {
      name,
      direction: input.direction,
      keys: [...(group?.keys ?? []), ...(subGroup?.keys ?? []), ...orderKeys(input, time, catalog)],
    },
  };
}

/**
 * A records list's display as a View or a reader's preference holds it (wave 7): an order as made or by an Attribute the list can order by, no grouping,
 * sub-grouping, or finished cases, and columns that are the Object's Attributes; each refusal at
 * its path under `at`.
 */
export function recordListDisplay(
  display: RecordDisplayInput,
  catalog: QueryCatalog,
  time: QueryTime,
  at: string[],
): void {
  const fail = (key: string, message: string) =>
    invalid(message, [{ path: [...at, key], message }]);
  const shapeProblem = recordDisplayShape(display);
  if (shapeProblem) throw fail(...shapeProblem);
  if (display.sort === "attribute")
    try {
      recordValueOrder(catalog, display.sort_attribute, time, display.direction ?? "asc");
    } catch (error) {
      throw error instanceof ServiceError ? fail("sort_attribute", error.message) : error;
    }
  const known = new Set(catalog.attributes.map((a) => `attribute:${a.id}`));
  if ((display.columns ?? []).some((column) => !known.has(column.toLowerCase())))
    throw fail("columns", "A list of records shows only its object's attributes as columns.");
}

interface RecordDisplayInput {
  sort?: string | undefined;
  sort_attribute?: string | undefined;
  direction?: "asc" | "desc" | undefined;
  group?: string | undefined;
  sub_group?: string | undefined;
  finished?: string | undefined;
  columns?: string[] | undefined;
  insight?: unknown;
}

/** What a records display holds that a records list has no place for, as a path and a sentence. */
function recordDisplayShape(display: RecordDisplayInput): [string, string] | null {
  if (display.sort !== undefined && display.sort !== "created" && display.sort !== "attribute")
    return ["sort", "A list of records is ordered as made or by an attribute."];
  if (display.group !== undefined && display.group !== "none")
    return ["group", "A list of records has no grouping."];
  const extra = (["sub_group", "finished", "insight"] as const).find(
    (key) => display[key] !== undefined,
  );
  return extra ? [extra, "A list of records has no such setting."] : null;
}
