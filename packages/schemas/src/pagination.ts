import { z } from "zod";

/**
 * A page of at most `max` rows, `fallback` (else `max`) when the client names no limit. A query string
 * carries text, so a client may send the number or its digits; both parse the same.
 */
export const limitUpTo = (max: number, fallback = max) =>
  z.coerce.number<number | string>().int().min(1).max(max).default(fallback);

/**
 * Cursor pagination (docs/api-surface.md): the cursor is opaque to the client, which only echoes
 * `next_cursor`; the service builds it from the list's keyset (packages/service/src/pagination.ts).
 */
export const pageInput = {
  limit: limitUpTo(200, 50),
  cursor: z.string().optional(),
};

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });

/**
 * A page of a list a screen counts before reading it all: on the first page, `total` rows match its
 * filters; null on a page read by cursor.
 */
export const countedPage = <T extends z.ZodType>(item: T) =>
  page(item).extend({ total: z.int().nullable() });
