import { z } from "zod";

/** Input fragments the operations share, spelled once. */

/**
 * A row's id: every table's primary key is a UUID, so a malformed one is refused as invalid before
 * any query runs. Definition ids (Requirements, Stages, Milestones, Outcomes) and slugs are free
 * strings an author chooses, and a document source names its items in its own way; neither is this.
 */
export const rowId = z.uuid();

/** Whether a string is a row's id as `rowId` reads one; the one test for a UUID. */
export const isRowId = (value: string): boolean => rowId.safeParse(value).success;

/** Lower-case letters, digits, dashes, and underscores; starts with a letter. */
export const slug = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]*$/,
    "A slug is lower-case letters, digits, dashes, and underscores, and starts with a letter.",
  );

/** A name a person gives a definition, trimmed: "Enter a name." when empty; `what` names the field. */
export const named = (what = "name") =>
  z.string().trim().min(1, `Enter a ${what}.`).max(200, `A ${what} is at most 200 characters.`);

/** An ISO 8601 instant with its offset, as JSON carries one. */
export const instant = z.iso.datetime({ offset: true });

/** An ISO 8601 instant, as `as_of` reads take it (docs/api-surface.md). */
export const asOf = instant.transform((d) => new Date(d)).optional();

/** A day, `YYYY-MM-DD`. */
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");

/** A Project id, or null for the Organization level; absent means both. */
export const nullableProject = rowId.nullable().optional();

/** A boolean that also arrives as `true` or `false` in a query string. */
export const queryBoolean = z.union([z.boolean(), z.stringbool()]).optional();

/** An id a client minted in UUIDv7 form (docs/client-architecture.md: ids are generated on the client). */
export const clientId = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    "must be a UUIDv7 in lower case",
  )
  .optional();

/** An Actor id, or `me` for the caller. */
export const actorOrMe = z.union([z.literal("me"), rowId]);
