import { z } from "zod";

/**
 * Cursor pagination (docs/api-surface.md): ids are UUIDv7, so `id` orders rows by creation and the
 * cursor is the last id seen, opaque to the client.
 */
export const pageInput = {
  // A query string carries text, so a client may send the number or its digits; both parse the same.
  limit: z.coerce.number<number | string>().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
};

export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable() });
