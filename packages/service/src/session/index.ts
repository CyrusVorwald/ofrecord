import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";

/**
 * The session the database binds a request or job to (docs/tenancy-and-authorization.md, Row-level
 * security). Every transaction runs as `ofrecord_app` with these settings set transaction-locally, so
 * a pooled connection carries nothing over and a deployment's login role gains nothing by itself.
 */
export interface Session {
  actorId?: string;
  organizationId?: string;
  organizationSlug?: string;
  worker?: boolean;
  idpIssuer?: string;
  idpSubject?: string;
  magicLinkHash?: string;
}

/** A bound session: an enabled Actor of the Organization. */
export interface BoundSession {
  actorId: string;
  organizationId: string;
}

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const settings: [keyof Session, string][] = [
  ["actorId", "app.actor_id"],
  ["organizationId", "app.organization_id"],
  ["organizationSlug", "app.organization_slug"],
  ["worker", "app.worker"],
  ["idpIssuer", "app.idp_issuer"],
  ["idpSubject", "app.idp_subject"],
  ["magicLinkHash", "app.magic_link_hash"],
];

/** Runs `fn` in one transaction as `ofrecord_app` with the session applied; commits on return, rolls back on throw. */
export async function withSession<T>(
  db: Db,
  session: Session,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL ROLE ofrecord_app`);
    for (const [key, name] of settings) {
      const raw = session[key];
      const value = raw === undefined ? "" : raw === true ? "on" : raw === false ? "" : raw;
      await tx.execute(sql`SELECT set_config(${name}, ${value}, true)`);
    }
    return fn(tx);
  });
}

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
    .filter((f) => f.dataTypeID === TIMESTAMPTZ || f.dataTypeID === TIMESTAMP)
    .map((f) => f.name);
  if (timestampColumns.length === 0) return result.rows as T[];
  return result.rows.map((row) => {
    const out = { ...row };
    for (const name of timestampColumns) {
      const v = out[name];
      if (typeof v === "string") out[name] = parseTimestamp(v) ?? v;
    }
    return out;
  }) as T[];
}

const TIMESTAMPTZ = 1184;
const TIMESTAMP = 1114;

const timestamptz =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** Postgres text such as `2026-06-01 09:00:00.5+00` to an instant. */
function parseTimestamp(text: string): Date | null {
  const m = timestamptz.exec(text);
  if (!m) return null;
  const [, date, time, fraction = "", zone = "Z"] = m;
  const millis = fraction ? fraction.slice(0, 4).padEnd(4, "0") : "";
  const offset =
    zone === "Z"
      ? "Z"
      : zone.length === 3
        ? `${zone}:00`
        : zone.includes(":")
          ? zone
          : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const parsed = new Date(`${date}T${time}${millis}${offset}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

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
