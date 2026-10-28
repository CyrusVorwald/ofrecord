import { canonical } from "@ofrecord/engine";
import type { Issue } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { asSystem } from "../permissions.ts";
import { displayNameOf } from "../records/display-name.ts";
import { type AttributeDef, recordIssues, withDefaults } from "../records/values.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { type CellLookups, cellValue, type Override, readsAs, reviewed } from "./cells.ts";
import { folded, keyOf } from "./columns.ts";

/**
 * What an import will do with each row of its file (wave 7, OR-7), as Attio's import plans before
 * it runs: create a record, update the one a unique Attribute matches, or skip the row with every
 * reason at once. The plan is read again under the same rules when the import is applied, and
 * the apply is refused when it no longer counts as the preview did, so what the preview said is
 * what happens.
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
  /** The rows whose name matches a record the caller reads, while no unique Attribute is mapped. */
  duplicates: { attribute: string; count: number; names: string[] } | null;
}

export type OnMatch = "skip" | "update" | "create";

/** The unique Attribute rows are matched by: External id first, then the others mapped, in order made. */
function matchAttribute(mapped: readonly AttributeDef[]): AttributeDef | null {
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
                 AND lower(t.title) = ANY(${textArray(names)})`,
        )
      : [];
  const emails = [...new Set(valuesOf("actor_reference"))];
  const members = emails.length
    ? await rows<{ actor_id: string; email: string }>(
        tx,
        sql`SELECT actor_id, lower(email) AS email FROM members
             WHERE lower(email) = ANY(${textArray(emails)}) AND status <> 'removed'`,
      )
    : [];
  return {
    records: (objectId, name) =>
      found.filter((r) => r.object_id === objectId && r.name === name).map((r) => r.id),
    actor: (email) => members.find((m) => m.email === email)?.actor_id,
  };
}

/**
 * Who holds each value of a unique Attribute now, by canonical value, and whether the caller reads
 * that record (review S3): uniqueness is the System's, as the database's index is, so a row that
 * would clash with a record the caller cannot read is skipped as "already in use" rather than
 * failing the whole apply, and is never told which record holds it.
 */
async function holders(
  scope: Scoped,
  objectId: string,
  a: AttributeDef,
  values: readonly unknown[],
): Promise<Map<string, { id: string; readable: boolean }>> {
  if (values.length === 0) return new Map();
  const found = await asSystem(scope.tx, scope.session, (tx) =>
    rows<{ record_id: string; value: unknown }>(
      tx,
      sql`SELECT v.record_id, v.value FROM attribute_values v JOIN records r ON r.id = v.record_id
           WHERE v.attribute_id = ${a.id} AND v.active_until IS NULL AND r.object_id = ${objectId}
             AND r.archived_at IS NULL AND v.value = ANY(${sql`ARRAY[${sql.join(
               values.map((v) => jsonb(v)),
               sql`, `,
             )}]`})`,
    ),
  );
  const readable = new Set(
    found.length
      ? (
          await rows<{ id: string }>(
            scope.tx,
            sql`SELECT id FROM records WHERE id = ANY(${uuidArray(found.map((f) => f.record_id))})`,
          )
        ).map((r) => r.id)
      : [],
  );
  return new Map(
    found.map((f) => [
      canonical(f.value as never),
      { id: f.record_id, readable: readable.has(f.record_id) },
    ]),
  );
}

/** What planning reads with: the transaction, and the session the System's reads are bound to. */
interface Scoped {
  tx: Tx;
  session: { organizationId: string };
}

/** An import as planning reads it: its cells, their spreadsheet rows, its mapping, and its review. */
export interface PlanInput {
  /** The file's header row, which pairs an amount's column with its currency's. */
  header?: readonly string[];
  mapping: readonly (string | null)[];
  rows: readonly string[][];
  lines: readonly number[];
  overrides: Readonly<Record<string, Readonly<Record<string, Override>>>>;
  /** What a row whose name matches a record already there does; skipped when not said. */
  onMatch?: OnMatch;
}

/** The column an issue at `["values", slug]` is about, or null for an Attribute no column fills. */
const columnOf = (mapping: readonly (string | null)[], issue: Issue) => {
  const n = mapping.findIndex((key) => key !== null && keyOf(key).slug === String(issue.path[1]));
  return n === -1 ? null : n;
};

/**
 * Each currency column's partner, by the amount's column: an unmapped column headed "<Attribute
 * name> currency", as a list's export writes a currency (second review S4), whose cell gives the
 * amount its code when its own cell names none.
 */
function currencyColumns(mapped: readonly (AttributeDef | null)[], header: readonly string[]) {
  const pairs = new Map<number, number>();
  mapped.forEach((a, n) => {
    if (a?.type !== "currency" || a.is_multi_value) return;
    const partner = header.findIndex(
      (name, k) => mapped[k] === null && folded(name) === folded(`${a.name} currency`),
    );
    if (partner !== -1) pairs.set(n, partner);
  });
  return pairs;
}

/**
 * Each column that gives a currency Attribute its code, by that column: the Attribute's key, which
 * the mapping step names beside the column, though no Attribute takes it (re-check R3-N3).
 */
export function currencyPartners(
  attributes: readonly AttributeDef[],
  mapping: readonly (string | null)[],
  header: readonly string[],
) {
  const mapped = mappedOf(attributes, mapping);
  return new Map(
    [...currencyColumns(mapped, header)].map(([amount, partner]) => [
      partner,
      mapped[amount]?.slug ?? null,
    ]),
  );
}

/** An amount's Attribute as its row reads it: its code from the partner column's cell, if any. */
function withCurrency(a: AttributeDef, cells: readonly string[], partner: number | undefined) {
  const code = partner === undefined ? "" : (cells[partner] ?? "").trim().toUpperCase();
  return code ? { ...a, config: { ...a.config, currency: code } } : a;
}

/** A row's values read from its cells, and the problems with the cells that could not be read. */
function readRow(
  mapped: readonly (AttributeDef | null)[],
  cells: readonly string[],
  found: CellLookups,
  overrides: PlanInput["overrides"],
  at: { currencies?: ReadonlyMap<number, number>; parts?: readonly (string | null)[] } = {},
) {
  const values: Record<string, unknown> = {};
  const problems: PlannedRow["problems"] = [];
  mapped.forEach((a, n) => {
    if (!a) return;
    const cell = cells[n] ?? "";
    // A part of an address (6.6): the row's parts gather into one address, blank parts left out.
    const part = at.parts?.[n];
    if (part) {
      const text = cell.trim();
      if (text) values[a.slug] = { ...(values[a.slug] as object | undefined), [part]: text };
      return;
    }
    const read = cellValue(
      withCurrency(a, cells, at.currencies?.get(n)),
      cell,
      found,
      overrides[String(n)]?.[cell.trim()],
    );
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
  held: ReadonlyMap<string, ReadonlyMap<string, { id: string }>>;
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
    // Never which record: one the caller may not read is told of no more than create-record tells.
    if (holder && holder.id !== at.record_id)
      problems.push({ column, message: `This ${a.name} is already in use.` });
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
 * Each row of the file planned against the Object's Records as they are now. The job's mapping
 * holds each column's Attribute key or null; it was checked against the Object's Attributes
 * beforehand. A row a unique value matches to a record the caller reads updates it.
 */
export async function planRows(
  scope: Scoped,
  objectId: string,
  attributes: readonly AttributeDef[],
  job: PlanInput,
): Promise<Plan> {
  const { mapping } = job;
  const mapped = mappedOf(attributes, mapping);
  const found = await lookups(scope.tx, mapped, job.rows);
  const at = { currencies: currencyColumns(mapped, job.header ?? []), parts: partsOf(mapping) };
  const read = job.rows.map((row) => readRow(mapped, row, found, job.overrides, at));
  const match = matchAttribute(mapped.filter((a): a is AttributeDef => a !== null));
  const naming = match ? null : namedBy(await namingOf(scope.tx, objectId, attributes), mapping);
  const byName = naming ? await namesHeld(scope.tx, objectId, naming, read) : new Map();
  // Every unique Attribute's holders now, so a row that would clash is skipped, not refused.
  const unique = mapped.filter((a): a is AttributeDef => !!a?.is_unique && !a.is_multi_value);
  const held = new Map<string, Map<string, { id: string; readable: boolean }>>();
  for (const a of unique)
    held.set(
      a.slug,
      await holders(
        scope,
        objectId,
        a,
        read.flatMap((r) => (r.values[a.slug] == null ? [] : [r.values[a.slug]])),
      ),
    );
  const seen = new Map<string, Map<string, number>>(unique.map((a) => [a.slug, new Map()]));
  const duplicates: string[] = [];
  // A row whose name a record already holds, while no unique Attribute is mapped (RL-5c).
  const matchByName = (values: Readonly<Record<string, unknown>>) => {
    const named = naming && byName.get(nameKey(values[naming.slug]));
    if (!naming || !named) return null;
    duplicates.push(named.name);
    return nameMatch(named, job.onMatch ?? "skip", mapping.indexOf(naming.slug));
  };
  const planned = read.map(({ values, problems }, i): PlannedRow => {
    // Numbered as the spreadsheet numbers it (N1).
    const row = job.lines[i] ?? i + 2;
    const byNaming = matchByName(values);
    if (byNaming?.problem) problems.push(byNaming.problem);
    const record_id = matchedRecord(match, values, held) ?? byNaming?.record_id ?? null;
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
      cells: [...(job.rows[i] ?? [])],
      problems,
      values,
    };
  });
  return {
    match,
    rows: planned,
    duplicates:
      naming && duplicates.length
        ? {
            attribute: naming.slug,
            count: duplicates.length,
            names: [...new Set(duplicates)].slice(0, 5),
          }
        : null,
  };
}

/** A name as rows and records are matched by it: on one line, outer spaces trimmed, lowercase. */
const nameKey = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().toLowerCase() : "";

/** The naming Attribute rows are matched by, when a column fills it whole; else null. */
const namedBy = (naming: AttributeDef | null, mapping: readonly (string | null)[]) =>
  naming && naming.type === "text" && mapping.includes(naming.slug) ? naming : null;

/**
 * The records the caller reads whose display name is one a row gives, by that name (records-lists
 * RL-5c): row security reads only what the caller may, so a record they cannot read is never
 * matched nor named.
 */
async function namesHeld(
  tx: Tx,
  objectId: string,
  naming: AttributeDef,
  read: readonly { values: Record<string, unknown> }[],
): Promise<Map<string, { name: string; ids: string[] }>> {
  const names = [...new Set(read.map((r) => nameKey(r.values[naming.slug])).filter(Boolean))];
  if (!names.length) return new Map();
  const found = await rows<{ id: string; title: string }>(
    tx,
    sql`SELECT r.id, t.title FROM records r
          CROSS JOIN LATERAL (SELECT ${displayNameOf(sql`r.id`, null)} AS title) t
         WHERE r.object_id = ${objectId} AND r.archived_at IS NULL
           AND lower(t.title) = ANY(${textArray(names)})
         ORDER BY r.id`,
  );
  const held = new Map<string, { name: string; ids: string[] }>();
  for (const r of found) {
    const key = nameKey(r.title);
    const was = held.get(key);
    held.set(key, { name: was?.name ?? r.title.trim(), ids: [...(was?.ids ?? []), r.id] });
  }
  return held;
}

/** What a row whose name matches does, as the import's `on_match` says. */
function nameMatch(
  named: { name: string; ids: string[] },
  onMatch: OnMatch,
  column: number,
): { record_id: string | null; problem: Problems[number] | null } {
  if (onMatch === "create") return { record_id: null, problem: null };
  if (onMatch === "skip")
    return {
      record_id: null,
      problem: { column, message: `${named.name} is already here, so this row is skipped.` },
    };
  return named.ids.length === 1
    ? { record_id: named.ids[0] as string, problem: null }
    : {
        record_id: null,
        problem: {
          column,
          message: `More than one record is named ${named.name}, so this row cannot tell which to update.`,
        },
      };
}

/** The part of an address each column fills, or null, by the mapping. */
const partsOf = (mapping: readonly (string | null)[]) =>
  mapping.map((key) => (key ? keyOf(key).part : null));

/**
 * The Attribute that names an Object's records (display-name.ts): the one it chose, else its first
 * text Attribute, not archived, in the order made.
 */
export async function namingOf(tx: Tx, objectId: string, attributes: readonly AttributeDef[]) {
  const chosen = await rows<{ title_attribute_id: string | null }>(
    tx,
    sql`SELECT title_attribute_id FROM objects WHERE id = ${objectId}`,
  );
  const live = attributes.filter((a) => !a.archived_at);
  const id = chosen[0]?.title_attribute_id;
  return (id ? live.find((a) => a.id === id) : live.find((a) => a.type === "text")) ?? null;
}

/** The record a row's unique value matches, when the caller reads it; else null. */
function matchedRecord(
  match: AttributeDef | null,
  values: Readonly<Record<string, unknown>>,
  held: ReadonlyMap<string, ReadonlyMap<string, { id: string; readable: boolean }>>,
): string | null {
  if (!match || values[match.slug] == null) return null;
  const holder = held.get(match.slug)?.get(canonical(values[match.slug] as never));
  return holder?.readable ? holder.id : null;
}

const mappedOf = (attributes: readonly AttributeDef[], mapping: readonly (string | null)[]) => {
  const bySlug = new Map(attributes.map((a) => [a.slug, a]));
  return mapping.map((key) => (key ? (bySlug.get(keyOf(key).slug) ?? null) : null));
};

export interface DistinctValue {
  column: number;
  raw: string;
  rows: number;
  reads_as: string | null;
  problem: string | null;
  override: Override | null;
}

/**
 * Each mapped column's distinct values for the review (Attio's Review values): those a lookup
 * reads (a choice, a record, a person, yes or no, a date) and every value a column cannot read, its
 * unreadable first and then the most common, at most `cap` a column; with how many each has.
 */
export async function distinctValues(
  tx: Tx,
  attributes: readonly AttributeDef[],
  job: PlanInput,
  cap: number,
): Promise<{ values: DistinctValue[]; totals: { column: number; distinct: number }[] }> {
  const mapped = mappedOf(attributes, job.mapping);
  const found = await lookups(tx, mapped, job.rows);
  const parts = partsOf(job.mapping);
  const values: DistinctValue[] = [];
  const totals: { column: number; distinct: number }[] = [];
  mapped.forEach((a, column) => {
    // A part of an address is text as it stands, so nothing of it is reviewed.
    if (!a || parts[column]) return;
    const counts = new Map<string, number>();
    for (const row of job.rows) {
      const raw = (row[column] ?? "").trim();
      if (raw) counts.set(raw, (counts.get(raw) ?? 0) + 1);
    }
    const listed = [...counts].flatMap(([raw, n]): DistinctValue[] => {
      const read = cellValue(a, raw, found);
      const problem = "problem" in read ? read.problem : null;
      if (!problem && !reviewed(a.type)) return [];
      const override = job.overrides[String(column)]?.[raw] ?? null;
      const reads = "value" in read ? readsAs(a, read.value, raw) : null;
      return [{ column, raw, rows: n, reads_as: reads, problem, override }];
    });
    if (!listed.length) return;
    totals.push({ column, distinct: listed.length });
    listed.sort((x, y) => Number(!!y.problem) - Number(!!x.problem) || y.rows - x.rows);
    values.push(...listed.slice(0, cap));
  });
  return { values, totals };
}
