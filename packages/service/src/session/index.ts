import type { Tx } from "@ofrecord/db";
import type { BoundSession, Session } from "@ofrecord/db/session";
import type { sql } from "drizzle-orm";
import { types } from "pg";

export { withSession } from "@ofrecord/db";
/**
 * The session the database binds a request or job to (docs/tenancy-and-authorization.md, Row-level
 * security). Every transaction runs as `ofrecord_app` with these settings set transaction-locally, so
 * a pooled connection carries nothing over and a deployment's login role gains nothing by itself.
 * The settings and the transaction that binds them are defined once in the db package, which the
 * schema suite shares.
 */
export type { BoundSession, Session, Tx };

/**
 * Rows of a query, typed by the caller. `tx.execute` returns snake_case columns, which is the wire
 * shape, and leaves timestamps as Postgres text; the columns the result describes as timestamps
 * become Dates here, as the driver would make them, and no other column is touched.
 */
export async function rows<T = Record<string, unknown>>(
  tx: Tx,
  query: ReturnType<typeof sql>,
): Promise<T[]> {
  const result = (await tx.execute(query)) as {
    rows: Record<string, unknown>[];
    fields?: { name: string; dataTypeID: number }[];
  };
  const timestampColumns = (result.fields ?? [])
    .filter((f) => f.dataTypeID === TIMESTAMPTZ)
    .map((f) => f.name);
  if (timestampColumns.length === 0) return result.rows as T[];
  return result.rows.map((row) => {
    const out = { ...row };
    for (const name of timestampColumns) {
      const v = out[name];
      if (typeof v === "string") out[name] = parseTimestamptz(v);
    }
    return out;
  }) as T[];
}

const TIMESTAMPTZ = 1184;
/** Drizzle's execute leaves timestamptz as text, so this applies pg's own parser. */
const parseTimestamptz = types.getTypeParser(TIMESTAMPTZ, "text");

export async function one<T = Record<string, unknown>>(
  tx: Tx,
  query: ReturnType<typeof sql>,
): Promise<T | undefined> {
  return (await rows<T>(tx, query))[0];
}

/** The one row a query must return, such as a row just inserted; anything else is a bug, not a not-found. */
export async function exactlyOne<T = Record<string, unknown>>(
  tx: Tx,
  query: ReturnType<typeof sql>,
  what: string,
): Promise<T> {
  const found = await rows<T>(tx, query);
  if (found.length !== 1) throw new Error(`Expected exactly one ${what}, found ${found.length}.`);
  return found[0] as T;
}
