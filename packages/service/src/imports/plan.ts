import { canonical } from "@ofrecord/engine";
import type { Issue } from "@ofrecord/schemas";
import { RECORD_ID_KEY } from "@ofrecord/schemas/contracts/imports";
import { splitValues } from "@ofrecord/schemas/csv-split";
import { type SQL, sql } from "drizzle-orm";
import { asSystem } from "../permissions.ts";
import { displayNameOf } from "../records/display-name.ts";
import { type AttributeDef, recordIssues, withDefaults } from "../records/values.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { valueCheckOptions } from "../value-era.ts";
import {
  type Cell,
  type CellLookups,
  cellValue,
  type Override,
  readsAs,
  reviewed,
} from "./cells.ts";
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
  /**
   * The cells of optional Attributes it could not read, each at its column with why: the row is
   * imported with them left empty, never skipped for them (clarity critique, lists).
   */
  left_empty: { column: number; message: string }[];
  /** The values the row writes, by Attribute key: those its cells give. */
  values: Record<string, unknown>;
  /** For a skipped row, whether a problem, the importer's choice, or a merge skips it. */
  skip_reason: "problem" | "chosen" | "merged" | null;
  /** The rule that found the record it updates: its Record ID, a unique value, or its name. */
  matched_by: "record_id" | "unique" | "name" | null;
}

export interface Plan {
  match: AttributeDef | null;
  /** How rows find their records: a Record ID column, a unique Attribute, or the name. */
  match_by: "record_id" | "unique" | "name" | null;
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

/** The names in reference columns and the emails or names in person columns, read in one query each. */
async function lookups(
  tx: Tx,
  mapped: readonly (AttributeDef | null)[],
  cells: readonly string[][],
): Promise<CellLookups> {
  const valuesOf = (type: string) =>
    mapped.flatMap((a, n) =>
      a?.type === type
        ? cells.flatMap((row) =>
            (a.is_multi_value ? splitValues(row[n] ?? "") : [(row[n] ?? "").trim()])
              .map((v) => v.toLowerCase())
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
  const said = [...new Set(valuesOf("actor_reference"))];
  const members = said.length
    ? await rows<{ actor_id: string; email: string; name: string }>(
        tx,
        sql`SELECT m.actor_id, lower(m.email) AS email, lower(a.display_name) AS name
              FROM members m JOIN actors a ON a.id = m.actor_id
             WHERE (lower(m.email) = ANY(${textArray(said)}) OR lower(a.display_name) = ANY(${textArray(said)}))
               AND m.status <> 'removed'`,
      )
    : [];
  return {
    records: (objectId, name) =>
      found.filter((r) => r.object_id === objectId && r.name === name).map((r) => r.id),
    // An email first; else a name, which only one Member must have (C9).
    actors: (text) => {
      const byEmail = members.filter((m) => m.email === text);
      const matched = byEmail.length ? byEmail : members.filter((m) => m.name === text);
      return [...new Set(matched.map((m) => m.actor_id))];
    },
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

/**
 * Whether a cell's problem leaves its value empty, the row kept: an option an optional attribute
 * does not have (clarity critique, lists). Any other problem, or one of a required attribute, skips
 * the row.
 */
const leavesEmpty = (read: { unknown?: true }, a: AttributeDef) =>
  read.unknown === true && !a.is_required;

/**
 * What a row says of a cell read: its problem, which skips the row, or what it left empty or left
 * out, the row kept; nothing for a cell read whole or blank.
 */
function noteOf(read: Cell, a: AttributeDef): { message: string; left: boolean } | null {
  if ("value" in read) return read.leftOut ? { message: read.leftOut, left: true } : null;
  if ("problem" in read) return { message: read.problem, left: leavesEmpty(read, a) };
  return null;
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
  const left: PlannedRow["left_empty"] = [];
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
    const note = noteOf(read, a);
    if (note) (note.left ? left : problems).push({ column: n, message: note.message });
  });
  if (cells.slice(mapped.length).some((c) => c.trim() !== ""))
    problems.push({ column: null, message: "This row has more cells than the header names." });
  return { values, problems, left };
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
    : recordIssues(attributes, withDefaults(attributes, values, valueCheckOptions()));
  const named = new Set(told.map((p) => p.column));
  return issues
    .map((issue) => ({ column: columnOf(mapping, issue), message: issue.message }))
    .filter((p) => p.column === null || !named.has(p.column));
}

/**
 * Each row of the file planned against the Object's Records as they are now. The job's mapping
 * holds each column's Attribute key, `@id`, or null; it was checked against the Object's Attributes
 * beforehand. A row finds the record it updates by its Record ID, else a unique value, else, while
 * no unique Attribute is mapped, its name as `on_match` says; a later row naming a record an earlier
 * row already updates is skipped, and new rows sharing a name merge into the first (review B1), as
 * Attio's import merges duplicates inside the file.
 */
export async function planRows(
  scope: Scoped,
  objectId: string,
  attributes: readonly AttributeDef[],
  job: PlanInput,
  namingAttribute?: AttributeDef | null,
): Promise<Plan> {
  const { mapping } = job;
  const mapped = mappedOf(attributes, mapping);
  const found = await lookups(scope.tx, mapped, job.rows);
  const at = { currencies: currencyColumns(mapped, job.header ?? []), parts: partsOf(mapping) };
  const read = job.rows.map((row) => readRow(mapped, row, found, job.overrides, at));
  const lines = read.map((_, i) => job.lines[i] ?? i + 2);
  const finder = await finderFor(scope, {
    objectId,
    attributes,
    job,
    mapped,
    read,
    namingAttribute,
  });
  const { match, naming, names, held, idColumn } = finder;
  const unique = [...held.keys()].map(
    (slug) => mapped.find((a) => a?.slug === slug) as AttributeDef,
  );
  // Each row's record and why it is skipped, before its values are judged.
  const matched = read.map((r, i) => findRecord(finder, r, job.rows[i]?.[idColumn] ?? ""));
  const merged = naming ? mergeNewRows(read, matched, names, naming, lines) : new Map();
  const judge = { attributes, mapping, unique, held, nameColumn: finder.nameColumn };
  const seen = new Map<string, Map<string, number>>(unique.map((a) => [a.slug, new Map()]));
  const planned = read.map(
    (r, i): PlannedRow => ({
      ...judgeRow(judge, r, matched[i] as Found, {
        row: lines[i] as number,
        into: merged.get(i),
        seen,
      }),
      left_empty: r.left,
      cells: [...(job.rows[i] ?? [])],
    }),
  );
  claimOnce(planned, {
    record_id: idColumn,
    unique: match ? job.mapping.indexOf(match.slug) : -1,
    name: finder.nameColumn,
  });
  const { duplicates } = finder;
  return {
    match,
    match_by: idColumn !== -1 ? "record_id" : match ? "unique" : naming ? "name" : null,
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

/** What finding each row's record reads: the ids, unique values and names held now. */
async function finderFor(
  scope: Scoped,
  at: {
    objectId: string;
    attributes: readonly AttributeDef[];
    job: PlanInput;
    mapped: readonly (AttributeDef | null)[];
    read: readonly { values: Record<string, unknown> }[];
    namingAttribute: AttributeDef | null | undefined;
  },
): Promise<Finder> {
  const { objectId, job, mapped, read } = at;
  const match = matchAttribute(mapped.filter((a): a is AttributeDef => a !== null));
  const chosen =
    at.namingAttribute === undefined
      ? await namingOf(scope.tx, objectId, at.attributes)
      : at.namingAttribute;
  const naming = match ? null : namedBy(chosen, job.mapping);
  const idColumn = job.mapping.indexOf(RECORD_ID_KEY);
  return {
    idColumn,
    ids:
      idColumn === -1 ? new Set<string>() : await idsHeld(scope.tx, objectId, job.rows, idColumn),
    match,
    held: await uniqueHolders(scope, objectId, mapped, read),
    naming,
    nameColumn: naming ? job.mapping.indexOf(naming.slug) : -1,
    names: naming ? await namesHeld(scope.tx, objectId, naming, read) : noNames,
    onMatch: job.onMatch ?? "skip",
    duplicates: [],
  };
}

/** What finding each row's record reads, and what it gathers as the rows are read in order. */
interface Finder {
  idColumn: number;
  ids: ReadonlySet<string>;
  match: AttributeDef | null;
  held: Map<string, Map<string, { id: string; readable: boolean }>>;
  naming: AttributeDef | null;
  nameColumn: number;
  names: Names;
  onMatch: OnMatch;
  duplicates: string[];
}

type Found = {
  record_id: string | null;
  reason: PlannedRow["skip_reason"];
  /** The rule that found the row's record; null for a row that finds none. */
  by: PlannedRow["matched_by"];
};

/**
 * The record a row updates and why it is skipped, if it is: its Record ID, which never says
 * whether an id it may not read exists anywhere (owner decision a); else a unique value; else its
 * name, as `on_match` says. Which row of the file updates a record is settled once every row is
 * judged (`claimOnce`).
 */
function findRecord(
  f: Finder,
  { values, problems }: { values: Record<string, unknown>; problems: Problems },
  idCell: string,
): Found {
  const id = f.idColumn === -1 ? "" : idCell.trim().toLowerCase();
  const none: Found = { record_id: null, reason: null, by: null };
  if (id) {
    if (f.ids.has(id)) return { record_id: id, reason: null, by: "record_id" };
    problems.push({ column: f.idColumn, message: "No record here has this Record ID." });
    return none;
  }
  if (f.match) {
    const record_id = matchedRecord(f.match, values, f.held);
    return { record_id, reason: null, by: record_id ? "unique" : null };
  }
  return f.naming ? byName(f, values[f.naming.slug], problems) : none;
}

/**
 * One record is updated by one row (reviews B1, R2-S1): once every row is judged, the first row
 * that updates a record keeps it and a later one is skipped, said at the column that found it. A
 * row skipped for its own problem claims nothing, so a corrected row after a bad one still updates.
 */
function claimOnce(planned: PlannedRow[], columns: Record<NonNullable<Found["by"]>, number>) {
  const claimed = new Map<string, number>();
  for (const r of planned) {
    if (r.outcome !== "update" || !r.record_id) continue;
    const earlier = claimed.get(r.record_id);
    if (earlier === undefined) {
      claimed.set(r.record_id, r.row);
      continue;
    }
    const column = r.matched_by ? columns[r.matched_by] : -1;
    r.problems.push({
      column: column === -1 ? null : column,
      message: `Row ${earlier} already updates this record, so this row is skipped.`,
    });
    Object.assign(r, { outcome: "skip", record_id: null, skip_reason: "problem" });
  }
}

/** A row's record by its name, as the import's `on_match` says, the name noted as a duplicate. */
function byName(f: Finder, name: unknown, problems: Problems): Found {
  const named = f.names.byRow(name);
  if (!named) return { record_id: null, reason: null, by: null };
  f.duplicates.push(named.name);
  const decided = nameMatch(named, f.onMatch);
  if (decided.problem) problems.push({ column: f.nameColumn, message: decided.problem });
  return {
    record_id: decided.record_id,
    reason: decided.chosen ? "chosen" : null,
    by: decided.record_id ? "name" : null,
  };
}

/**
 * A row's outcome: merged into an earlier row, or its values judged as create-record and
 * update-record judge them, with a unique value's clash; a row with no imported value says so.
 */
function judgeRow(
  j: {
    attributes: readonly AttributeDef[];
    mapping: readonly (string | null)[];
    unique: readonly AttributeDef[];
    held: ReadonlyMap<string, ReadonlyMap<string, { id: string }>>;
    nameColumn: number;
  },
  { values, problems }: { values: Record<string, unknown>; problems: Problems },
  found: Found,
  at: { row: number; into: number | undefined; seen: Map<string, Map<string, number>> },
): Omit<PlannedRow, "cells" | "left_empty"> {
  const { record_id } = found;
  let reason = found.reason;
  if (at.into !== undefined) {
    reason = "merged";
    problems.push({
      column: j.nameColumn,
      message: `Merged into row ${at.into}, which has the same name.`,
    });
  } else if (Object.keys(values).length === 0 && problems.length === 0)
    problems.push({ column: null, message: "This row has no value in a column being imported." });
  else if (reason === null) {
    const { unique, held, mapping, attributes } = j;
    problems.push(
      ...uniqueProblems({ unique, values, row: at.row, record_id, held, seen: at.seen, mapping }),
    );
    problems.push(...checkProblems(attributes, mapping, values, record_id, problems));
  }
  const skipped = problems.length > 0;
  return {
    row: at.row,
    outcome: skipped ? "skip" : record_id ? "update" : "create",
    record_id,
    problems,
    values,
    skip_reason: skipped ? (reason ?? "problem") : null,
    matched_by: !skipped && record_id ? found.by : null,
  };
}

/** Each unique Attribute's holders now, so a row that would clash is skipped, not refused. */
async function uniqueHolders(
  scope: Scoped,
  objectId: string,
  mapped: readonly (AttributeDef | null)[],
  read: readonly { values: Record<string, unknown> }[],
) {
  const held = new Map<string, Map<string, { id: string; readable: boolean }>>();
  for (const a of mapped.filter((x): x is AttributeDef => !!x?.is_unique && !x.is_multi_value))
    held.set(
      a.slug,
      await holders(
        scope,
        objectId,
        a,
        read.flatMap((r) => (r.values[a.slug] == null ? [] : [r.values[a.slug]])),
      ),
    );
  return held;
}

/**
 * The rows that create a record and share a name with an earlier such row, each by the row it
 * merges into (review B1, as Attio merges duplicates inside the file): the later row's values fill
 * what the first lacks, and a list Attribute takes both rows' elements. A row with a problem of its
 * own is not merged, so its problem is said.
 */
function mergeNewRows(
  read: readonly { values: Record<string, unknown>; problems: Problems }[],
  matched: readonly { record_id: string | null; reason: PlannedRow["skip_reason"] }[],
  names: Names,
  naming: AttributeDef,
  lines: readonly number[],
) {
  const first = new Map<string, number>();
  const into = new Map<number, number>();
  read.forEach(({ values, problems }, i) => {
    if (problems.length || matched[i]?.record_id || matched[i]?.reason) return;
    const key = names.keyOf(values[naming.slug]);
    if (!key) return;
    const earlier = first.get(key);
    if (earlier === undefined) {
      first.set(key, i);
      return;
    }
    fillFrom(read[earlier]?.values as Record<string, unknown>, values);
    into.set(i, lines[earlier] as number);
  });
  return into;
}

/** `target` filled from `values`: what it lacks taken, a list given the elements it lacks. */
function fillFrom(target: Record<string, unknown>, values: Readonly<Record<string, unknown>>) {
  for (const [slug, value] of Object.entries(values)) {
    const was = target[slug];
    if (was == null) target[slug] = value;
    else if (Array.isArray(was) && Array.isArray(value)) {
      const kept = new Set(was.map((v) => canonical(v as never)));
      target[slug] = [...was, ...value.filter((v) => !kept.has(canonical(v as never)))];
    }
  }
}

/** The ids among a Record ID column's cells that are records of the Object the caller reads. */
async function idsHeld(tx: Tx, objectId: string, cells: readonly string[][], column: number) {
  const ids = [
    ...new Set(
      cells
        .map((row) => (row[column] ?? "").trim().toLowerCase())
        .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)),
    ),
  ];
  if (!ids.length) return new Set<string>();
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT id FROM records WHERE object_id = ${objectId} AND archived_at IS NULL AND id = ANY(${uuidArray(ids)})`,
  );
  return new Set(found.map((r) => r.id));
}

/** What a row's name finds: its key as the database folds it, and the records holding that name. */
interface Names {
  keyOf(value: unknown): string | undefined;
  byRow(value: unknown): { name: string; ids: string[] } | undefined;
}
const noNames: Names = { keyOf: () => undefined, byRow: () => undefined };

/** A name as the database folds it for matching: on one line, trimmed, lowercase by its collation. */
const folding = (text: SQL) => sql`lower(regexp_replace(btrim(${text}), '[[:space:]]+', ' ', 'g'))`;

/**
 * The records the caller reads whose naming Attribute holds a name a row gives, by that name's key
 * (records-lists RL-5c). The Attribute's own current values are read, not the display name, so a
 * record titled by another value is never matched by it (review N3), and both sides are folded by
 * the database, so a name and a row agree whatever their script (N2). Row security reads only what
 * the caller may, so a record they cannot read is never matched nor named.
 */
async function namesHeld(
  tx: Tx,
  objectId: string,
  naming: AttributeDef,
  read: readonly { values: Record<string, unknown> }[],
): Promise<Names> {
  const given = [
    ...new Set(
      read.flatMap((r) =>
        typeof r.values[naming.slug] === "string" ? [r.values[naming.slug] as string] : [],
      ),
    ),
  ];
  if (!given.length) return noNames;
  const keys = await rows<{ name: string; key: string }>(
    tx,
    sql`SELECT n.name, ${folding(sql`n.name`)} AS key FROM unnest(${textArray(given)}) AS n(name)`,
  );
  const keyOf = new Map(keys.map((k) => [k.name, k.key]));
  const found = await rows<{ id: string; name: string; key: string }>(
    tx,
    sql`SELECT v.record_id AS id, v.value #>> '{}' AS name, ${folding(sql`v.value #>> '{}'`)} AS key
          FROM attribute_values v JOIN records r ON r.id = v.record_id
         WHERE v.attribute_id = ${naming.id} AND v.active_until IS NULL
           AND r.object_id = ${objectId} AND r.archived_at IS NULL
           AND ${folding(sql`v.value #>> '{}'`)} = ANY(${textArray([...new Set(keyOf.values())])})
         ORDER BY v.record_id`,
  );
  const held = new Map<string, { name: string; ids: string[] }>();
  for (const r of found) {
    const was = held.get(r.key);
    if (was?.ids.includes(r.id)) continue;
    held.set(r.key, { name: was?.name ?? r.name.trim(), ids: [...(was?.ids ?? []), r.id] });
  }
  return {
    keyOf: (value) => (typeof value === "string" ? keyOf.get(value) : undefined),
    byRow: (value) => {
      const key = typeof value === "string" ? keyOf.get(value) : undefined;
      return key ? held.get(key) : undefined;
    },
  };
}

/** The naming Attribute rows are matched by, when a column fills it whole; else null. */
const namedBy = (naming: AttributeDef | null, mapping: readonly (string | null)[]) =>
  naming && naming.type === "text" && mapping.includes(naming.slug) ? naming : null;

/** What a row whose name matches does, as the import's `on_match` says. */
function nameMatch(
  named: { name: string; ids: string[] },
  onMatch: OnMatch,
): { record_id: string | null; problem: string | null; chosen: boolean } {
  if (onMatch === "create") return { record_id: null, problem: null, chosen: false };
  if (onMatch === "skip")
    return { record_id: null, problem: "Already here, skipped as chosen above.", chosen: true };
  return named.ids.length === 1
    ? { record_id: named.ids[0] as string, problem: null, chosen: false }
    : {
        record_id: null,
        problem: `More than one record is named ${named.name}, so this row cannot tell which to update.`,
        chosen: false,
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
