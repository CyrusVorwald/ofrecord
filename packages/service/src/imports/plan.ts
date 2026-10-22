import { canonical } from "@ofrecord/engine";
import type { Issue } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { displayNameOf } from "../records/display-name.ts";
import { type AttributeDef, recordIssues, withDefaults } from "../records/values.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { type CellLookups, cellValue } from "./cells.ts";

/**
 * What an import will do with each row of its file (wave 7, OR-7), as Attio's import plans before
 * it runs: create a record, update the one a unique Attribute matches, or skip the row with every
 * reason at once. The plan is read again under the same rules when the import is applied, so what
 * the preview said is what happens.
 */
export interface PlannedRow {
  row: number;
  outcome: "create" | "update" | "skip";
  record_id: string | null;
  cells: string[];
  problems: { column: number | null; message: string }[];
  /** The values the row writes, by Attribute key: those its cells give. */
  values: Record<string, unknown>;
}

export interface Plan {
  match: AttributeDef | null;
  rows: PlannedRow[];
}

/** The unique Attribute rows are matched by: External id first, then the others mapped, in order made. */
export function matchAttribute(mapped: readonly AttributeDef[]): AttributeDef | null {
  const unique = mapped.filter((a) => a.is_unique && !a.is_multi_value);
  return unique.find((a) => a.slug === "external_id") ?? unique[0] ?? null;
}

/** The names in reference columns and the emails in person columns, read in one query each. */
async function lookups(
  tx: Tx,
  mapped: readonly (AttributeDef | null)[],
  cells: readonly string[][],
): Promise<CellLookups> {
  const valuesOf = (type: string) =>
    mapped.flatMap((a, n) =>
      a?.type === type
        ? cells.flatMap((row) =>
            (row[n] ?? "")
              .split(a.is_multi_value ? ";" : "\u0000")
              .map((v) => v.trim().toLowerCase())
              .filter(Boolean),
          )
        : [],
    );
  const objects = [
    ...new Set(
      mapped.flatMap((a) => (a?.type === "record_reference" ? [String(a.config.object_id)] : [])),
    ),
  ];
  const names = [...new Set(valuesOf("record_reference"))];
  const found =
    objects.length && names.length
      ? await rows<{ id: string; object_id: string; name: string }>(
          tx,
          sql`SELECT r.id, r.object_id, lower(t.title) AS name FROM records r
                CROSS JOIN LATERAL (SELECT ${displayNameOf(sql`r.id`, null)} AS title) t
               WHERE r.object_id = ANY(${uuidArray(objects)}) AND r.archived_at IS NULL
                 AND lower(t.title) = ANY(${names}::text[])`,
        )
      : [];
  const emails = [...new Set(valuesOf("actor_reference"))];
  const members = emails.length
    ? await rows<{ actor_id: string; email: string }>(
        tx,
        sql`SELECT actor_id, lower(email) AS email FROM members
             WHERE lower(email) = ANY(${emails}::text[]) AND status <> 'removed'`,
      )
    : [];
  return {
    records: (objectId, name) =>
      found.filter((r) => r.object_id === objectId && r.name === name).map((r) => r.id),
    actor: (email) => members.find((m) => m.email === email)?.actor_id,
  };
}

/** The Records of the Object that hold each value of a unique Attribute now, by canonical value. */
async function holders(
  tx: Tx,
  objectId: string,
  a: AttributeDef,
  values: readonly unknown[],
): Promise<Map<string, string>> {
  if (values.length === 0) return new Map();
  const found = await rows<{ record_id: string; value: unknown }>(
    tx,
    sql`SELECT v.record_id, v.value FROM attribute_values v JOIN records r ON r.id = v.record_id
         WHERE v.attribute_id = ${a.id} AND v.active_until IS NULL AND r.object_id = ${objectId}
           AND r.archived_at IS NULL AND v.value = ANY(${sql`ARRAY[${sql.join(
             values.map((v) => jsonb(v)),
             sql`, `,
           )}]`})`,
  );
  return new Map(found.map((f) => [canonical(f.value as never), f.record_id]));
}

/** The column an issue at `["values", slug]` is about, or null for an Attribute no column fills. */
const columnOf = (mapping: readonly (string | null)[], issue: Issue) => {
  const n = mapping.indexOf(String(issue.path[1]));
  return n === -1 ? null : n;
};

/** A row's values read from its cells, and the problems with the cells that could not be read. */
function readRow(
  mapped: readonly (AttributeDef | null)[],
  cells: readonly string[],
  found: CellLookups,
) {
  const values: Record<string, unknown> = {};
  const problems: PlannedRow["problems"] = [];
  mapped.forEach((a, n) => {
    if (!a) return;
    const read = cellValue(a, cells[n] ?? "", found);
    if ("value" in read) values[a.slug] = read.value;
    else if ("problem" in read) problems.push({ column: n, message: read.problem });
  });
  if (cells.slice(mapped.length).some((c) => c.trim() !== ""))
    problems.push({ column: null, message: "This row has more cells than the header names." });
  return { values, problems };
}

type Problems = PlannedRow["problems"];

/**
 * A row's clashes on its unique Attributes: the same value as an earlier row of the file, or as a
 * Record other than the one it updates. `seen` gathers the file's values as the rows are read.
 */
function uniqueProblems(at: {
  unique: readonly AttributeDef[];
  values: Readonly<Record<string, unknown>>;
  row: number;
  record_id: string | null;
  held: ReadonlyMap<string, ReadonlyMap<string, string>>;
  seen: Map<string, Map<string, number>>;
  mapping: readonly (string | null)[];
}): Problems {
  const problems: Problems = [];
  for (const a of at.unique) {
    const value = at.values[a.slug];
    if (value == null) continue;
    const key = canonical(value as never);
    const column = at.mapping.indexOf(a.slug);
    const earlier = at.seen.get(a.slug)?.get(key);
    if (earlier !== undefined)
      problems.push({
        column,
        message: `Row ${earlier} has the same ${a.name}, and it must be unique.`,
      });
    else at.seen.get(a.slug)?.set(key, at.row);
    const holder = at.held.get(a.slug)?.get(key);
    if (holder && holder !== at.record_id)
      problems.push({ column, message: `Another record has this ${a.name}.` });
  }
  return problems;
}

/**
 * The values judged as `create-record` and `update-record` judge them: a new Record's with its
 * defaults and every required Attribute, a matched one's as a change. A column a cell's problem
 * already names is not named again.
 */
function checkProblems(
  attributes: readonly AttributeDef[],
  mapping: readonly (string | null)[],
  values: Readonly<Record<string, unknown>>,
  recordId: string | null,
  told: Problems,
): Problems {
  const issues = recordId
    ? recordIssues(attributes, values, { partial: true })
    : recordIssues(attributes, withDefaults(attributes, values));
  const named = new Set(told.map((p) => p.column));
  return issues
    .map((issue) => ({ column: columnOf(mapping, issue), message: issue.message }))
    .filter((p) => p.column === null || !named.has(p.column));
}

/**
 * Each row of the file planned against the Object's Records as they are now. `mapping` holds each
 * column's Attribute key or null; it was checked against the Object's Attributes beforehand.
 */
export async function planRows(
  tx: Tx,
  objectId: string,
  attributes: readonly AttributeDef[],
  mapping: readonly (string | null)[],
  cells: readonly string[][],
): Promise<Plan> {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  const mapped = mapping.map((slug) => (slug ? (bySlug.get(slug) ?? null) : null));
  const found = await lookups(tx, mapped, cells);
  const read = cells.map((row) => readRow(mapped, row, found));
  const match = matchAttribute(mapped.filter((a): a is AttributeDef => a !== null));
  // Every unique Attribute's holders now, so a row that would clash is skipped, not refused.
  const unique = mapped.filter((a): a is AttributeDef => !!a?.is_unique && !a.is_multi_value);
  const held = new Map<string, Map<string, string>>();
  for (const a of unique)
    held.set(
      a.slug,
      await holders(
        tx,
        objectId,
        a,
        read.flatMap((r) => (r.values[a.slug] == null ? [] : [r.values[a.slug]])),
      ),
    );
  const seen = new Map<string, Map<string, number>>(unique.map((a) => [a.slug, new Map()]));
  const planned = read.map(({ values, problems }, i): PlannedRow => {
    // Numbered as the spreadsheet numbers it, the header being row 1.
    const row = i + 2;
    const key = match && values[match.slug] != null ? canonical(values[match.slug] as never) : null;
    const record_id = (match && key && held.get(match.slug)?.get(key)) || null;
    // A row with nothing in the columns imported says so, not what it lacks.
    if (Object.keys(values).length === 0 && problems.length === 0)
      problems.push({ column: null, message: "This row has no value in a column being imported." });
    else {
      problems.push(...uniqueProblems({ unique, values, row, record_id, held, seen, mapping }));
      problems.push(...checkProblems(attributes, mapping, values, record_id, problems));
    }
    return {
      row,
      outcome: problems.length ? "skip" : record_id ? "update" : "create",
      record_id,
      cells: [...(cells[i] ?? [])],
      problems,
      values,
    };
  });
  return { match, rows: planned };
}
