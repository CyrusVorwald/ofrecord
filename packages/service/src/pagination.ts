import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { invalid } from "./errors.ts";
import { rows, type Tx } from "./session/index.ts";

/**
 * Cursor pagination (docs/api-surface.md): ids are UUIDv7, so `id` orders rows by creation and the
 * cursor is the last id seen, opaque to the client.
 */
export const pageInput = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
};

export type PageInput = { limit: number; cursor?: string | undefined };

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw invalid("That cursor is not valid.");
  return id;
}

export const encodeCursor = (id: string): string => Buffer.from(id).toString("base64url");

/** Trims one extra fetched row into `{ items, next_cursor }`. */
export function toPage<T extends { id: string }>(fetched: T[], limit: number): Page<T> {
  const items = fetched.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next_cursor: fetched.length > limit && last ? encodeCursor(last.id) : null,
  };
}

/** The pieces a paged query splices in: the cursor predicate and the order-and-limit tail. */
export interface PageClauses {
  /** `(cursor IS NULL OR column > cursor)`, to AND into the WHERE clause. */
  after: SQL;
  /** `ORDER BY column LIMIT limit + 1`. */
  tail: SQL;
}

/**
 * Runs one paged query. `column` names the id column as the query aliases it; `build` writes the
 * SELECT with the clauses spliced in. The extra row fetched decides whether a next page exists.
 */
export async function pagedRows<T extends { id: string }>(
  tx: Tx,
  input: PageInput,
  column: SQL,
  build: (clauses: PageClauses) => SQL,
): Promise<Page<T>> {
  const after = decodeCursor(input.cursor);
  const fetched = await rows<T>(
    tx,
    build({
      after: sql`(${after}::uuid IS NULL OR ${column} > ${after}::uuid)`,
      tail: sql`ORDER BY ${column} LIMIT ${input.limit + 1}`,
    }),
  );
  return toPage(fetched, input.limit);
}
