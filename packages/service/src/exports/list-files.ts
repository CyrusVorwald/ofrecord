import type { listCases, listRecords } from "@ofrecord/schemas";
import {
  type CsvColumn,
  type CsvValue,
  csvHead,
  csvLines,
  joinValues,
} from "@ofrecord/schemas/csv";
import { slugOf } from "@ofrecord/schemas/slug";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { heldValues } from "../cases/list-columns.ts";
import { caseListWhere, readCaseList, stateNames } from "../cases/reads.ts";
import { readAllCases } from "../permissions.ts";
import { archivedAt } from "../records/display-name.ts";
import { readRecordList } from "../records/index.ts";
import { valueTexter } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";

/**
 * A list's CSV (wave 7, RL-1), the same whether it is answered at once or built in the background:
 * the list's own read under its requester's session, so a case, record, or value they cannot read
 * is never written; through the Audit package's writer and its formula guard; a number as its
 * numeral and a date as its day, so a spreadsheet sums and sorts them (review S3). It is written
 * a page at a time (second review B1): each page's rows, values, and the names they reference are
 * read, written as lines, and let go before the next, so a list of 100,000 holds one page.
 */

export type CaseListInput = z.output<typeof listCases.input>;
export type RecordListInput = z.output<typeof listRecords.input>;
type CaseItem = z.input<typeof listCases.output>["items"][number];
type RecordItem = z.input<typeof listRecords.output>["items"][number];

/** An Attribute shown as a column, with what writing its cells needs. */
interface Column {
  id: string;
  slug: string;
  name: string;
  type: string;
  is_multi_value: boolean;
  config: Record<string, unknown>;
}

/** The file's name: where the list is, which list, and the UTC day it was made. */
export const listFileName = (parts: readonly (string | null | undefined)[], now: Date) =>
  `${parts
    .filter((p): p is string => !!p)
    .map((p) => slugOf(p, "list"))
    .join("-")}-${now.toISOString().slice(0, 10)}.csv`;

/** An instant as the file writes it: ISO 8601 in UTC, as the API and the Audit package do. */
const iso = (at: string | Date | null | undefined) => (at ? new Date(at).toISOString() : null);

/** A case's open requirements as its row reads them: "Budget review · Finance role · Due 3 May 2026". */
const waitingOn = (c: CaseItem) =>
  c.summary.open_requirements
    .map((r) => [r.name, r.waiting_on_short, r.due_text].filter(Boolean).join(" · "))
    .join("\n");

/** The soonest due instant of a case's open requirements. */
const soonestDue = (c: CaseItem) =>
  c.summary.open_requirements.flatMap((r) => iso(r.due_at) ?? []).sort()[0] ?? null;

/** A value, one or several, as a list. */
const many = (value: unknown): unknown[] =>
  value === null || value === undefined ? [] : Array.isArray(value) ? value : [value];

/**
 * The headers an Attribute writes and how a row's values become its cells: a number or a rating
 * of one value as its numeral; a currency of one value as its amount's numeral, then its currency
 * in a column of its own; a date as its day and a time as its instant, in UTC; anything else, or
 * several values, as a person reads it.
 */
function cellsOf(a: Column, text: (value: unknown) => string) {
  const one = !a.is_multi_value;
  if (one && (a.type === "number" || a.type === "rating"))
    return {
      headers: [a.name],
      cells: (v: unknown[]): CsvValue[] => [typeof v[0] === "number" ? v[0] : null],
    };
  if (one && a.type === "currency")
    return {
      headers: [a.name, `${a.name} currency`],
      cells: (v: unknown[]): CsvValue[] => {
        const held = v[0] as { amount?: string; currency?: string } | undefined;
        const amount = Number(held?.amount);
        return [
          held?.amount !== undefined && Number.isFinite(amount) ? amount : null,
          held?.currency ?? null,
        ];
      },
    };
  if (a.type === "date")
    return {
      headers: [a.name],
      cells: (v: unknown[]): CsvValue[] => [
        joinValues(v.map((d) => String(d).slice(0, 10))) || null,
      ],
    };
  if (a.type === "timestamp")
    return {
      headers: [a.name],
      cells: (v: unknown[]): CsvValue[] => [joinValues(v.map((d) => iso(String(d)) ?? "")) || null],
    };
  // Several values joined by the mark an import splits them at, a value holding it quoted, so the
  // file imports back (C9; eow-c review).
  return {
    headers: [a.name],
    cells: (v: unknown[]): CsvValue[] => [
      v.length === 0
        ? null
        : a.is_multi_value || a.type === "multi_select"
          ? joinValues(v.map((e) => text(e)).filter(Boolean))
          : text(v[0]),
    ],
  };
}

/** The columns asked for, in their order, that `known` holds: the list's own Attributes alone (N6). */
const columnsIn = (keys: readonly string[] | undefined, known: readonly Column[]) =>
  (keys ?? []).flatMap((key) => {
    const id = key.slice("attribute:".length).toLowerCase();
    return known.filter((a) => a.id.toLowerCase() === id);
  });

/** What a list's file held once written: its rows, the list's total, its columns, where it read. */
export interface Written {
  count: number;
  /** The list's total, as its first page counted it; null until that page is read. */
  total: number | null;
  columns: string[];
  /**
   * What reading it took (second review S1): the projects whose rows the file holds, and for a
   * case list whether every case of the project was read, not only the reader's own.
   */
  scope: ReadScope;
}

/** What a list export's file was read with, which a download needs to hold still. */
export interface ReadScope {
  project_ids: string[];
  all_cases?: boolean;
  /**
   * For a case list read by someone who reads only their own cases, the cases it holds, each of
   * which they must still read (re-check R3-N4).
   */
  case_ids?: string[];
}

export const written = (): Written => ({
  count: 0,
  total: null,
  columns: [],
  scope: { project_ids: [] },
});

/** The names an Attribute's values reference, read for one page's values. */
const texterFor = (
  ctx: OperationContext,
  columns: readonly Column[],
  held: readonly unknown[][],
  asOf: Date | null,
) =>
  valueTexter(
    ctx.tx,
    held.flatMap((values, i) =>
      values.map((value) => ({ type: columns[i]?.type ?? "text", value })),
    ),
    asOf,
    // Exact, so the import reads every value back as it is stored.
    "all",
  );

/** The file's columns of each Attribute, a header per cell it makes, from a row's values. */
function attributeColumns<T>(
  columns: readonly Column[],
  text: (a: Column, value: unknown) => string,
  valuesOf: (row: T, a: Column) => unknown[],
): CsvColumn<T>[] {
  return columns.flatMap((a) => {
    const w = cellsOf(a, (value) => text(a, value));
    return w.headers.map((name, part) => ({
      name,
      value: (row: T) => w.cells(valuesOf(row, a))[part] ?? null,
    }));
  });
}

/** A header needs no names: the columns as a header row reads them. */
const unnamed = () => "";

/**
 * A list's pages, `size` rows each, each row once (a case shown in several groups is one row of
 * the file), the first page's total kept.
 */
async function* pagesOf<T extends { id: string }>(
  read: (
    cursor: string | undefined,
  ) => Promise<{ items: T[]; next_cursor: string | null; total?: number | null }>,
  file: Written,
): AsyncGenerator<T[]> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    if (cursor === undefined) file.total = page.total ?? 0;
    const fresh = page.items.filter((item) => !seen.has(item.id) && !!seen.add(item.id));
    if (fresh.length) yield fresh;
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
}

type CaseLine = { item: CaseItem; values: Map<string, unknown[]> | undefined };

/** A case list's columns: the core ones, then each Attribute column the list holds, in order. */
const caseFileColumns = (
  columns: readonly Column[],
  text: (a: Column, value: unknown) => string,
): CsvColumn<CaseLine>[] => [
  { name: "Case", value: ({ item }) => item.number },
  { name: "Title", value: ({ item }) => item.title },
  { name: "Process", value: ({ item }) => item.process_name },
  { name: "State", value: ({ item }) => stateNames[item.final_state ?? "active"] },
  { name: "Stages", value: ({ item }) => item.summary.active_stages.map((s) => s.name) },
  { name: "Waiting on", value: ({ item }) => waitingOn(item) },
  { name: "Due", value: ({ item }) => soonestDue(item) },
  { name: "Overdue", value: ({ item }) => (item.summary.overdue ? "yes" : "no") },
  { name: "Started", value: ({ item }) => iso(item.started_at) },
  { name: "Last changed", value: ({ item }) => iso(item.updated_at) },
  ...attributeColumns(columns, text, ({ values }: CaseLine, a) => values?.get(a.id) ?? []),
];

/** The Attribute columns a case list may export: a process's of the project, or of its object (N6). */
async function caseColumns(ctx: OperationContext, input: CaseListInput, asOf: Date | null) {
  const { catalog } = await caseListWhere(ctx, input.project_id, input, asOf);
  const owners = await rows<{ id: string; object_id: string | null }>(
    ctx.tx,
    sql`SELECT id::text AS id, object_id::text AS object_id FROM processes WHERE project_id = ${input.project_id}`,
  );
  const own = new Set(owners.flatMap((p) => [p.id, ...(p.object_id ? [p.object_id] : [])]));
  return columnsIn(
    input.columns,
    catalog.attributes.filter((a) => own.has(a.process_id ?? a.object_id ?? "")),
  );
}

/**
 * The case list's CSV, a chunk at a time: the head, then each page's lines. `file` says, as it
 * goes, how many it wrote, the list's total, its columns, and what reading it took.
 */
export async function* caseListCsv(
  ctx: OperationContext,
  input: CaseListInput,
  options: { only?: readonly string[] | undefined; size: number },
  file: Written,
): AsyncGenerator<string> {
  const asOf = input.as_of ?? null;
  const columns = await caseColumns(ctx, input, asOf);
  file.columns = columns.map((a) => a.id);
  const whole = ctx.permissions.project(input.project_id).has(readAllCases);
  const own: string[] = [];
  file.scope = {
    project_ids: [input.project_id],
    all_cases: whole,
    ...(whole ? {} : { case_ids: own }),
  };
  yield csvHead(caseFileColumns(columns, unnamed));
  // The columns' values are read below, a page at a time, not by the list's own read.
  const list = { ...input, columns: undefined };
  for await (const items of pagesOf(
    (cursor) => readCaseList(ctx, { ...list, limit: options.size, cursor }, options.only),
    file,
  )) {
    const values = await caseValues(ctx, items, columns, asOf);
    const text = await texterFor(
      ctx,
      columns,
      columns.map((a) => items.flatMap((i) => values.get(i.id)?.get(a.id) ?? [])),
      asOf,
    );
    yield csvLines(
      caseFileColumns(columns, text),
      items.map((item) => ({ item, values: values.get(item.id) })),
    );
    if (!whole) own.push(...items.map((item) => item.id));
    file.count += items.length;
  }
}

/** The values of the columns' Attributes each case holds, by case, then by Attribute. */
async function caseValues(
  ctx: OperationContext,
  items: readonly { id: string }[],
  columns: readonly Column[],
  asOf: Date | null,
) {
  const out = new Map<string, Map<string, unknown[]>>();
  if (items.length === 0 || columns.length === 0) return out;
  const held = await heldValues(ctx, items, columns, asOf);
  for (const h of held) {
    const byAttribute = out.get(h.case_id) ?? new Map<string, unknown[]>();
    byAttribute.set(h.attribute_id, [...(byAttribute.get(h.attribute_id) ?? []), h.value]);
    out.set(h.case_id, byAttribute);
  }
  return out;
}

/**
 * The object's Attributes live at the list's instant, by their archive periods (re-check minor 1),
 * or now, which a records list's columns may name.
 */
async function objectColumns(
  ctx: OperationContext,
  objectId: string,
  asOf: Date | null,
): Promise<Column[]> {
  const live = asOf ? sql`${archivedAt(sql`attributes`, asOf)} IS NULL` : sql`archived_at IS NULL`;
  return rows<Column>(
    ctx.tx,
    sql`SELECT id::text AS id, slug, name, type, is_multi_value, config FROM attributes
         WHERE object_id = ${objectId} AND ${live}`,
  );
}

/**
 * A records list's columns: each record's own id, which an import of the file matches exactly
 * (owner, 28 October, as HubSpot's and Attio's "Record ID"), its name, the Attribute columns in
 * order, and when it was made.
 */
const recordFileColumns = (
  columns: readonly Column[],
  text: (a: Column, value: unknown) => string,
): CsvColumn<RecordItem>[] => [
  { name: "Record ID", value: (r) => r.id },
  { name: "Name", value: (r) => r.title },
  ...attributeColumns(columns, text, (r: RecordItem, a) => many(r.values[a.slug])),
  { name: "Created", value: (r) => iso(r.created_at) },
];

/** A records list's CSV, a chunk at a time, as `caseListCsv` writes a case list's. */
export async function* recordListCsv(
  ctx: OperationContext,
  input: RecordListInput,
  options: {
    columns?: readonly string[] | undefined;
    only?: readonly string[] | undefined;
    /** The projects whose rows the export leaves out (review S2). */
    leftOut?: readonly string[] | undefined;
    size: number;
  },
  file: Written,
): AsyncGenerator<string> {
  const columns = columnsIn(
    options.columns,
    await objectColumns(ctx, input.object_id, input.as_of ?? null),
  );
  file.columns = columns.map((a) => a.id);
  const projects = new Set<string>();
  yield csvHead(recordFileColumns(columns, unnamed));
  for await (const items of pagesOf<RecordItem>(
    (cursor) =>
      readRecordList(ctx, { ...input, limit: options.size, cursor }, options.only, options.leftOut),
    file,
  )) {
    const text = await texterFor(
      ctx,
      columns,
      columns.map((a) => items.flatMap((r) => many(r.values[a.slug]))),
      input.as_of ?? null,
    );
    yield csvLines(recordFileColumns(columns, text), items);
    for (const r of items) if (r.project_id) projects.add(r.project_id);
    file.count += items.length;
    file.scope = { project_ids: [...projects].sort() };
  }
}
