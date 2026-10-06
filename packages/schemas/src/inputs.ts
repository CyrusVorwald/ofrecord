import { z } from "zod";
import { MAX_NAME_LENGTH } from "./limits.ts";

/** Input fragments the operations share, spelled once. */

/**
 * A row's id: every table's primary key is a UUID, so a malformed one is refused as invalid before
 * any query runs. Definition ids (Requirements, Stages, Milestones, Outcomes) and slugs are free
 * strings an author chooses, and a document source names its items in its own way; neither is this.
 * It is read in lower case, the form Postgres answers, so a string comparison agrees with the database.
 */
export const idOf = (error: string) => z.uuid({ error }).toLowerCase();
export const rowId = idOf("That is not an id.");

/** Whether a string is a row's id as `rowId` reads one; the one test for a UUID. */
export const isRowId = (value: string): boolean => rowId.safeParse(value).success;

/** Lower-case letters, digits, dashes, and underscores; starts with a letter; at most 100. */
export const slug = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]*$/,
    "A slug is lower-case letters, digits, dashes, and underscores, and starts with a letter.",
  )
  .max(100, "A slug is at most 100 characters.");

/** A name a person gives anything, trimmed and on one line: "Enter a name." when empty or missing. */
export const named = (what = "name", max = 200) =>
  z
    .string({ error: `Enter a ${what}.` })
    .trim()
    .min(1, `Enter a ${what}.`)
    .max(max, `A ${what} is at most ${max} characters.`)
    .refine((s) => !/\p{Cc}/u.test(s), `A ${what} cannot hold tabs or line breaks.`);

/** A Document's name, as long as a file's. */
export const documentName = named("name", MAX_NAME_LENGTH);

/** Text a person writes, trimmed, on as many lines as they like; Postgres text holds no NUL. */
export const written = (max: number, tooLong: string) =>
  z
    .string()
    .trim()
    .max(max, tooLong)
    .refine((s) => !s.includes("\u0000"), "Text cannot hold a null character.");

/** An ISO 8601 instant with its offset, as JSON carries one. */
export const instant = z.iso.datetime({ offset: true });

/** An ISO 8601 instant, as `as_of` reads take it (docs/api-surface.md). */
export const asOf = instant.transform((d) => new Date(d)).optional();

/** A day, `YYYY-MM-DD`. */
export const isoDate = z.iso.date({ error: "Enter a date." });

/** A Project id, or null for the Organization level; absent means both. */
export const nullableProject = rowId.nullable().optional();

/** A boolean that also arrives as `true` or `false` in a query string. */
export const queryBoolean = z
  .union([z.boolean(), z.stringbool({ truthy: ["true"], falsy: ["false"], case: "sensitive" })])
  .optional();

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
