import { z } from "zod";

/** Input fragments the operations share, spelled once. */

/** Lower-case letters, digits, dashes, and underscores; starts with a letter. */
export const slug = z
  .string()
  .regex(/^[a-z][a-z0-9_-]*$/, "must be lower-case letters, digits, dashes, or underscores");

/** An ISO 8601 instant, as `as_of` reads take it (docs/api-surface.md). */
export const asOf = z.iso
  .datetime({ offset: true })
  .transform((d) => new Date(d))
  .optional();

/** A day, `YYYY-MM-DD`. */
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");

/** A Project id, or null for the Organization level; absent means both. */
export const nullableProject = z.string().nullable().optional();

/** A boolean that also arrives as `true` or `false` in a query string. */
export const queryBoolean = z.union([z.boolean(), z.stringbool()]).optional();
