import { z } from "zod";
import { MAX_NAME_LENGTH } from "./limits.ts";
import { MAX_SLUG_LENGTH } from "./slug.ts";

/** Input fragments the operations share, spelled once. */

/**
 * A row's id: every table's primary key is a UUID, so a malformed one is refused as invalid before
 * any query runs. Definition ids (Requirements, Stages, Milestones, Outcomes) and slugs are free
 * strings an author chooses, and a document source names its items in its own way; neither is this.
 * It is read in lower case, the form Postgres answers, so a string comparison agrees with the database.
 */
export const idOf = (error: string) => z.uuid({ error }).toLowerCase();
export const rowId = idOf("That is not an id.");

/** A key an author or the product names, any text but empty: a choice's id, a Check's, a field's. */
export const key = z.string().min(1);

/** What a person types to search a list, 1 to 100 characters, matched as typed. */
export const searchQuery = z.string().min(1).max(MAX_SLUG_LENGTH);

/** Whether a string is a row's id as `rowId` reads one; the one test for a UUID. */
export const isRowId = (value: string): boolean => rowId.safeParse(value).success;

/** What a field over its limit says: "A note is at most 1,000 characters." */
const atMost = (what: string, max: number) =>
  `A ${what} is at most ${max.toLocaleString("en-GB")} characters.`;

/** Lowercase letters, digits, dashes, and underscores; starts with a letter; at most 100. */
export const slug = z
  .string()
  .regex(
    /^[a-z][a-z0-9_-]*$/,
    "A slug is lowercase letters, digits, dashes, and underscores, and starts with a letter.",
  )
  .max(MAX_SLUG_LENGTH, atMost("slug", MAX_SLUG_LENGTH));

/**
 * Why an administration write was made, for the record (wave 7, SA-1): kept in its audit entry
 * beside who made it and when; optional, as principle 11 leaves a reason everywhere but a Return
 * and a Reject.
 */
export const recordedReason = z
  .string({ error: "Enter a reason as text." })
  .trim()
  .min(1, "Enter a reason, or leave it out.")
  .max(1000, atMost("reason", 1000))
  .optional();

/** A name a person gives anything, trimmed and on one line: "Enter a name." when empty or missing. */
export const named = (what = "name", max = 200) =>
  z
    .string({ error: `Enter a ${what}.` })
    .trim()
    .min(1, `Enter a ${what}.`)
    .max(max, atMost(what, max))
    .refine((s) => !/\p{Cc}/u.test(s), `A ${what} cannot hold tabs or line breaks.`);

/** A Document's name, as long as a file's. */
export const documentName = named("name", MAX_NAME_LENGTH);

/** Text a person writes, trimmed, on as many lines as they like: "Enter a reason." when not text. */
export const written = (max: number, what: string) =>
  z
    .string({ error: `Enter a ${what}.` })
    .trim()
    .max(max, atMost(what, max));

/** An email address, as long as one can be (RFC 5321). */
export const emailAddress = z
  .email("Enter an email address.")
  .max(320, "An email address is at most 320 characters.");

/**
 * Whether a day or an instant falls in a year Postgres holds: from year 1, since ISO 8601's year 0
 * is refused ("date/time field value out of range").
 */
const fromYearOne = (s: string) => !s.startsWith("0000");

/**
 * Whether an RFC 3339 instant's offset is one Postgres reads: at most fifteen hours and fifty-nine
 * minutes either side of UTC, past which it refuses the value ("time zone displacement out of
 * range"). Every zone in use lies between -12:00 and +14:00.
 */
const heldOffset = (s: string) => {
  const hours = /[+-](\d{2}):\d{2}$/.exec(s)?.[1];
  return hours === undefined || Number(hours) <= 15;
};

/**
 * An RFC 3339 instant with its offset, as JSON carries one, bounded to what Postgres holds, so
 * every handler may bind it as it came; `error` is what a value that is no instant is told.
 */
export const instantOf = (error: string) =>
  z.iso
    .datetime({ offset: true, error })
    .refine(fromYearOne, "Enter a date from year 1.")
    .refine(heldOffset, "Enter a time zone offset of at most 15:59 from UTC.");

/** An instant, as `instantOf` reads one. */
export const instant = instantOf("Enter a date and time.");

/** An ISO 8601 instant read as a Date, or absent: `as_of`, and a range's bounds (docs/api-surface.md). */
export const optionalInstant = instant.transform((d) => new Date(d)).optional();

/** A day, `YYYY-MM-DD`. */
export const dayOf = (error: string) =>
  z.iso.date({ error }).refine(fromYearOne, "Enter a date from year 1.");
export const isoDate = dayOf("Enter a date.");

/**
 * The field sets an input names exactly one of, beside the refinement that holds it, so OpenAPI can
 * say it (`oneOf` on a body, `x-ofrecord-one-of` on a read's query) and a generated client or a
 * fuzzer stays inside it. Kept apart from the schema's own metadata, which MCP's tool schemas carry,
 * since a model provider refuses `oneOf` at the top of a tool's input.
 */
export const fieldSets = z.registry<{ sets: readonly (readonly string[])[] }>();

/** Records that `schema` names exactly one of `sets`, as its refinement checks. */
export const oneFieldSet = <T extends z.ZodType>(schema: T, ...sets: (readonly string[])[]): T => {
  fieldSets.add(schema, { sets });
  return schema;
};

/** An ISO 4217 currency code. */
const notCurrency = "A currency is three capital letters, such as USD.";
export const currencyCode = z.string({ error: notCurrency }).regex(/^[A-Z]{3}$/, notCurrency);

/**
 * A Project id; null or absent is the Organization level on a create, and every visible row on a
 * list.
 */
export const nullableProject = rowId.nullable().optional();

/** A boolean that also arrives as `true` or `false` in a query string. */
export const queryBoolean = z
  .union([z.boolean(), z.stringbool({ truthy: ["true"], falsy: ["false"], case: "sensitive" })])
  .optional();

/** A field's schema once optional, default, and nullable wrappers are removed. */
export function unwrapped(schema: z.ZodType): z.ZodType {
  let s: z.ZodType = schema;
  while (s instanceof z.ZodOptional || s instanceof z.ZodDefault || s instanceof z.ZodNullable) {
    s = (s as z.ZodOptional<z.ZodType>).unwrap();
  }
  return s;
}

/** An id a client minted, a lowercase UUIDv7 (docs/client-architecture.md: ids are generated on the client). */
export const clientId = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    "That is not an id.",
  )
  .optional();

/** An Actor id, or `me` for the caller. */
export const actorOrMe = z.union([z.literal("me"), rowId]);

/**
 * Whether `zone` names an IANA time zone this runtime knows, such as "Europe/London" or "UTC", at
 * most 64 characters: the one check every time zone the API takes goes through (wave 5 fix phase).
 */
export function isTimeZone(zone: string): boolean {
  if (zone.length === 0 || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** An IANA time zone, as a browser reports it (`Intl.DateTimeFormat().resolvedOptions().timeZone`). */
export const timeZone = z
  .string()
  .trim()
  .min(1, "Choose a time zone.")
  .max(64, "Choose a time zone such as Europe/London.")
  .refine(isTimeZone, "Choose a time zone such as Europe/London.");
