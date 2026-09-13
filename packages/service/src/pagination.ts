import { z } from "zod";
import { invalid } from "./errors.ts";

/**
 * Cursor pagination (docs/api-surface.md): ids are UUIDv7, so `id` orders rows by creation and the
 * cursor is the last id seen, opaque to the client.
 */
export const pageInput = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
};

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });

export function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw invalid("That cursor is not valid.");
  return id;
}

export const encodeCursor = (id: string): string => Buffer.from(id).toString("base64url");

/** Trims one extra fetched row into `{ items, next_cursor }`. */
export function toPage<T extends { id: string }>(fetched: T[], limit: number) {
  const items = fetched.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next_cursor: fetched.length > limit && last ? encodeCursor(last.id) : null,
  };
}
