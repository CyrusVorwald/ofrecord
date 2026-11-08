import { isRowId } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { invalid } from "./errors.ts";
import { rows, type Tx } from "./session/index.ts";

/**
 * Cursor pagination (docs/api-surface.md): every list pages on a keyset whose last key is unique,
 * and the cursor, opaque to the client, names the list's sort and carries the last row's keys. A
 * list of rows the server mints ids for pages on the id alone: ids are UUIDv7, so that is creation
 * order. Rows that take a client's id (Comments, Views) order by what the server records instead,
 * since a client's clock says nothing. The input fields and the page's schema are the contract's
 * (packages/schemas, pagination.ts); the queries are here.
 */
type PageInput = { limit: number; cursor?: string | undefined };

interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

type Direction = "asc" | "desc";

/**
 * One column of a keyset sort: the column as the query names it, how its value reads into the
 * cursor, and how a cursor's text reads back as a typed value, or null when it is not one. A key
 * reads into the cursor from SQL `text` the query selects beside the row, or from a `field` the row
 * already carries as text, such as its id.
 */
export interface SortKey {
  column: SQL;
  cursor: { text: SQL } | { field: string };
  parse(value: string): SQL | null;
  /** This key's own direction, where it differs from the sort's, as a group heading's does. */
  direction?: Direction;
}

/**
 * A keyset sort (docs/api-surface.md, cursor pagination): the keys in order, the last of them
 * unique. `name` names the list and its order; a cursor carries it, and a cursor from another list
 * or order is refused.
 */
export interface KeysetSort {
  name: string;
  direction: Direction;
  keys: readonly SortKey[];
}

/** The pieces a paged query splices in. */
interface PageClauses {
  /** The cursor predicate, to AND into the WHERE clause. */
  after: SQL;
  /** `ORDER BY ... LIMIT limit + 1`. */
  tail: SQL;
  /**
   * Each key's cursor text read from SQL, each after a comma, to follow the SELECT list's last
   * column: `SELECT ${columns}${keys}`. Empty when every key reads from the row.
   */
  keys: SQL;
}

/** An id key: the row's `id`, ordered as the sort is. */
export const idKey = (column: SQL, direction?: Direction): SortKey => ({
  column,
  cursor: { field: "id" },
  parse: (v) => (isRowId(v) ? sql`${v}::uuid` : null),
  ...(direction ? { direction } : {}),
});

/**
 * An instant key, carried as epoch microseconds, since a JavaScript Date keeps milliseconds only
 * and would skip or repeat rows. One encoding for every instant a cursor carries.
 */
export const instantKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`(extract(epoch FROM ${column}) * 1000000)::bigint::text` },
  // At most 18 digits after 1970 and 17 before it, so every accepted value is an instant Postgres
  // holds (4713 BC to 294276 AD), and every date a value holds (years 1 to 9999) is one.
  parse: (v) =>
    /^(-\d{1,17}|\d{1,18})$/.test(v)
      ? sql`('epoch'::timestamptz + ${v}::bigint * interval '1 microsecond')`
      : null,
});

/** An instant key that may be null, nulls last in either direction: past every date a value holds. */
export const nullableInstantKey = (column: SQL, direction: Direction): SortKey =>
  instantKey(
    sql`COALESCE(${column}, ${direction === "asc" ? sql`'9999-12-31T23:59:59Z'` : sql`'0001-01-01T00:00:00Z'`}::timestamptz)`,
  );

/** A number key that may be null, nulls last in either direction. */
export const nullableNumberKey = (column: SQL, direction: Direction): SortKey => {
  const filled = sql`COALESCE(${column}, ${direction === "asc" ? sql`1e30` : sql`-1e30`}::numeric)`;
  return {
    column: filled,
    cursor: { text: sql`${filled}::text` },
    parse: (v) => (/^-?\d{1,40}(\.\d{1,40})?$/.test(v) ? sql`${v}::numeric` : null),
  };
};

/** A whole-number rank, ascending. */
export const rankKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`${column}::text` },
  parse: (v) => (/^\d{1,6}$/.test(v) ? sql`${Number(v)}::int` : null),
  direction: "asc",
});

/** The largest Postgres `integer`: a whole-number key's cursor past it names no row. */
const INTEGER_MAX = 2_147_483_647;

/** An `integer` column that is unique in the list, such as a transcript line's `sequence`, ascending. */
export const integerKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`${column}::text` },
  parse: (v) =>
    /^-?\d{1,10}$/.test(v) && Math.abs(Number(v)) <= INTEGER_MAX ? sql`${Number(v)}::int` : null,
  direction: "asc",
});

/**
 * A text key in the C collation, which the sort and the cursor comparison share (DECISIONS.md,
 * "Order is by code unit"). A key holding NUL is refused, since `text` cannot hold it.
 */
export const textKey = (column: SQL, direction?: Direction): SortKey => ({
  column: sql`${column} COLLATE "C"`,
  cursor: { text: column },
  parse: (v) => (v.includes("\0") ? null : sql`${v}::text COLLATE "C"`),
  ...(direction ? { direction } : {}),
});

/** The highest code point: what an empty text key sorts as, so it comes last. */
export const LAST_TEXT = sql`chr(1114111)`;

/** A text key that may be null, nulls last in either direction. */
export const nullableTextKey = (column: SQL, direction: Direction): SortKey =>
  textKey(sql`COALESCE(${column}, ${direction === "asc" ? LAST_TEXT : sql`''`})`);

const Cursor = z.object({ s: z.string(), k: z.array(z.string()) });

const invalidCursor = () => invalid("That cursor is not valid.");

function decodeCursor(cursor: string | undefined, sort: KeysetSort): SQL[] | null {
  if (cursor === undefined) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const parsed = Cursor.safeParse(decoded);
  if (!parsed.success) throw invalidCursor();
  const { s, k } = parsed.data;
  if (s !== sort.name || k.length !== sort.keys.length) throw invalidCursor();
  return sort.keys.map((key, i) => {
    const value = k[i];
    const typed = value === undefined ? null : key.parse(value);
    if (!typed) throw invalidCursor();
    return typed;
  });
}

const past = (direction: Direction) => (direction === "asc" ? sql`>` : sql`<`);

/**
 * Rows past the cursor: one row comparison when every key runs one way, which an index serves;
 * otherwise the lexicographic expansion, each key compared once the earlier ones are equal.
 */
function afterClause(sort: KeysetSort, values: SQL[]): SQL {
  const directions = sort.keys.map((k) => k.direction ?? sort.direction);
  const [first] = directions;
  if (first && directions.every((d) => d === first)) {
    return sql`(${sql.join(
      sort.keys.map((k) => k.column),
      sql`, `,
    )}) ${past(first)} (${sql.join(values, sql`, `)})`;
  }
  const branches = sort.keys.map((key, i) => {
    const equal = sort.keys.slice(0, i).map((earlier, j) => sql`${earlier.column} = ${values[j]}`);
    return sql.join(
      [...equal, sql`${key.column} ${past(directions[i] ?? sort.direction)} ${values[i]}`],
      sql` AND `,
    );
  });
  return sql`(${sql.join(
    branches.map((b) => sql`(${b})`),
    sql` OR `,
  )})`;
}

const keyName = (i: number) => `page_key_${i}`;

/**
 * Runs one paged query ordered by a keyset sort. The query splices `after` into its WHERE clause,
 * `tail` at its end, and `keys` into its SELECT list when a key reads from SQL text; the rows come
 * back without those, and the cursor names the sort with the last row's keys. The extra row
 * fetched decides whether a next page exists.
 */
export async function pagedRowsBy<T extends object>(
  tx: Tx,
  input: PageInput,
  sort: KeysetSort,
  build: (clauses: PageClauses) => SQL,
): Promise<Page<T>> {
  const after = decodeCursor(input.cursor, sort);
  const selected = sort.keys.flatMap((k, i) =>
    "text" in k.cursor ? [sql`${k.cursor.text} AS ${sql.raw(keyName(i))}`] : [],
  );
  const fetched = await rows<T>(
    tx,
    build({
      after: after ? afterClause(sort, after) : sql`true`,
      tail: sql`ORDER BY ${sql.join(
        sort.keys.map(
          (k) =>
            sql`${k.column} ${(k.direction ?? sort.direction) === "asc" ? sql`ASC` : sql`DESC`}`,
        ),
        sql`, `,
      )} LIMIT ${input.limit + 1}`,
      keys: sql.join(
        selected.map((k) => sql`, ${k}`),
        sql``,
      ),
    }),
  );
  const items = fetched.slice(0, input.limit);
  const last = items.at(-1);
  const next_cursor =
    fetched.length > input.limit && last
      ? Buffer.from(
          JSON.stringify({
            s: sort.name,
            k: sort.keys.map((k, i) =>
              String(Reflect.get(last, "text" in k.cursor ? keyName(i) : k.cursor.field)),
            ),
          }),
        ).toString("base64url")
      : null;
  for (const item of items) {
    for (const [i, k] of sort.keys.entries()) {
      if ("text" in k.cursor) Reflect.deleteProperty(item, keyName(i));
    }
  }
  return { items, next_cursor };
}

/**
 * Runs one paged query ordered by id, the one-key case of `pagedRowsBy`: `list` names the list, so
 * its cursors are refused by any other, and `column` names the id as the query aliases it.
 */
export function pagedRows<T extends { id: string }>(
  tx: Tx,
  input: PageInput,
  list: string,
  column: SQL,
  build: (clauses: PageClauses) => SQL,
): Promise<Page<T>> {
  return pagedRowsBy<T>(tx, input, { name: list, direction: "asc", keys: [idKey(column)] }, build);
}

/** A page of rows by id: `from` the columns and tables, `where` the rows the list keeps. */
export const idPage = <T extends { id: string }>(
  tx: Tx,
  input: PageInput,
  list: string,
  from: SQL,
  where: SQL = sql`true`,
  column: SQL = sql`id`,
): Promise<Page<T>> =>
  pagedRows<T>(
    tx,
    input,
    list,
    column,
    (p) => sql`SELECT ${from} WHERE ${where} AND ${p.after} ${p.tail}`,
  );
