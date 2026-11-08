import { z } from "zod";
import { NAME_LENGTH_MAX, SEARCH_QUERY_MAX } from "./limits.ts";
import { DEFINITION_ID_MAX, SLUG_LENGTH_MAX } from "./slug.ts";
import { fromYearOne, heldOffset, isInstantText } from "./wall-time.ts";

// In the browser zod never tries `Function("")` to see whether it may compile its parsers: the
// web app's policy refuses eval, and the refused probe was reported on every page that loaded a
// check (end of wave 7, eow-a review S7). The parsers run as they do without it.
if ("document" in globalThis) z.config({ jitless: true });

/** Input fragments the operations share, spelled once. */

/**
 * A row's id: every table's primary key is a UUID, so a malformed one is refused as invalid before
 * any query runs. Definition ids and slugs are identifiers an author chooses (`definitionId`,
 * `slug`), and a document source names its items in its own way; neither is this.
 * It is read in lower case, the form Postgres answers, so a string comparison agrees with the database.
 */
export const idOf = (error: string) => z.uuid({ error }).toLowerCase();
export const rowId = idOf("That is not an id.");

/** A key an author or the product names, any text but empty: a choice's id, a Check's, a field's. */
export const key = z.string().min(1);

/** What a person types to search a list, 1 to 100 characters, matched as typed. */
export const searchQuery = z.string().min(1).max(SEARCH_QUERY_MAX);

/** What a field over its limit says: "A note is at most 1,000 characters." */
const atMost = (what: string, max: number) =>
  `A ${what} is at most ${max.toLocaleString("en-GB")} characters.`;

/** An identifier: lowercase letters, digits, dashes, and underscores, starting with a letter. */
const IDENTIFIER = /^[a-z][a-z0-9_-]*$/;

/** Lowercase letters, digits, dashes, and underscores; starts with a letter; at most 100. */
export const slug = z
  .string()
  .regex(
    IDENTIFIER,
    "A slug is lowercase letters, digits, dashes, and underscores, and starts with a letter.",
  )
  .max(SLUG_LENGTH_MAX, atMost("slug", SLUG_LENGTH_MAX));

/** The longest App slug (schemas E-1). */
const APP_SLUG_MAX = 40;
/** An App's slug as a pattern, for its channel `app:<slug>` to embed: a slug at most 40 long. */
export const APP_SLUG_PATTERN = `[a-z][a-z0-9-]{0,${APP_SLUG_MAX - 1}}`;

/**
 * An App's slug, as its channel `app:<slug>` names it: lowercase letters, digits, and dashes,
 * starting with a letter, at most 40 (schemas E-1). `error`, where given, is every refusal's words.
 */
export const appSlug = (error?: string) =>
  z
    .string({ error: error ?? "Enter the app's slug." })
    .regex(/^[a-z][a-z0-9-]*$/, error ?? "An app's slug is lowercase letters, digits, and dashes.")
    .max(APP_SLUG_MAX, error ?? `An app's slug is at most ${APP_SLUG_MAX} characters.`);

/**
 * A definition id of at most `max` characters (schemas A-5, N-1): a Requirement's, Stage's,
 * Milestone's, Rule table's, Check's or Outline's, an identifier as a slug is, since it reaches
 * URLs and the references that name it; `empty` is what an empty one is told, where a person
 * chooses it. Outcomes and Roles have none: they are named.
 */
export const definitionIdUpTo = (max: number, empty?: string) =>
  (empty ? z.string().min(1, { error: empty, abort: true }) : z.string())
    .regex(
      IDENTIFIER,
      "An id is lowercase letters, digits, dashes, and underscores, and starts with a letter.",
    )
    .max(max, `An id is at most ${max} characters.`);

/** A definition id as an author gives one: at most 64 characters. */
export const definitionId = definitionIdUpTo(DEFINITION_ID_MAX);

/**
 * A definition id as a reference names one: at most 100, so it takes the ids the engine derives
 * from an authored one, a Condition's `<id>-condition-<n>-provide`.
 */
export const definitionRef = definitionIdUpTo(SLUG_LENGTH_MAX);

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

/**
 * Why its author published a version (wave 7, AU-13), kept with it for whoever reads its history,
 * as GitHub keeps a revision's message: optional, trimmed, at most 500; blank is none.
 */
export const versionReason = z
  .string({ error: "Enter a reason as text." })
  .trim()
  .max(500, atMost("reason", 500))
  .optional();

/** The most a name a person gives anything holds, unless its field says otherwise (`named`). */
export const NAMED_MAX = 200;

/**
 * A name a person gives anything, trimmed and on one line: "Enter a name." when empty or missing,
 * or "Choose a role." with `verb` "Choose", where the name is picked from a list.
 */
export const named = (what = "name", max = NAMED_MAX, verb: "Enter" | "Choose" = "Enter") =>
  z
    .string({ error: `${verb} a ${what}.` })
    .trim()
    .min(1, `${verb} a ${what}.`)
    .max(max, atMost(what, max))
    .refine((s) => !/\p{Cc}/u.test(s), `A ${what} cannot hold tabs or line breaks.`);

/** A Document's name, as long as a file's. */
export const documentName = named("name", NAME_LENGTH_MAX);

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
 * An RFC 3339 instant with its offset, as JSON carries one, bounded to what Postgres holds, so
 * every handler may bind it as it came; `error` is what a value that is no instant is told.
 */
export const instantOf = (error: string) =>
  z.iso
    .datetime({ offset: true, error })
    .refine(fromYearOne, "Enter a date from year 1.")
    .refine(heldOffset, "Enter a time zone offset of at most 15:59 from UTC.")
    .refine(isInstantText, { error });

/** An instant, as `instantOf` reads one. */
export const instant = instantOf("Enter a date and time.");

/** An ISO 8601 instant read as a Date, or absent: `as_of`, and a range's bounds (docs/api-surface.md). */
export const optionalInstant = instant.transform((d) => new Date(d)).optional();

/** A day, `YYYY-MM-DD`. */
export const dayOf = (error: string) =>
  z.iso.date({ error }).refine(fromYearOne, "Enter a date from year 1.");
export const isoDate = dayOf("Enter a date.");

/**
 * An instant an answer carries: RFC 3339 with its offset, as `serialize` writes a Date and Postgres
 * a `timestamptz` inside JSON, so OpenAPI names it a `date-time` and the output parse refuses one in
 * Postgres's own text form (quality schemas A-17).
 */
export const answeredInstant = z.iso.datetime({ offset: true });

/** A day an answer carries, `YYYY-MM-DD`, which OpenAPI names a `date`. */
export const answeredDay = z.iso.date();

/**
 * The field sets an input names exactly one of, beside the refinement that holds it, so OpenAPI can
 * say it (`oneOf` on a body, `x-ofrecord-one-of` on a read's query) and a generated client or a
 * fuzzer stays inside it. Kept apart from the schema's own metadata, which MCP's tool schemas carry,
 * since a model provider refuses `oneOf` at the top of a tool's input.
 */
export const fieldSets = z.registry<{ sets: readonly (readonly string[])[] }>();

/**
 * `schema` naming exactly one of `sets`: the fields present among the sets' fields are one set's
 * fields, else `message`, at `path` (the whole input unless named). Checked and recorded in one
 * place, so the document's one-of and the refusal cannot drift apart (schemas D-1).
 */
export function oneFieldSet<T extends z.ZodType<object>>(
  schema: T,
  refusal: { message: string; path?: string[] },
  ...sets: (readonly string[])[]
): T {
  const fields = [...new Set(sets.flat())];
  const keyOf = (names: readonly string[]) => [...names].sort().join();
  const allowed = new Set(sets.map(keyOf));
  const checked = schema.superRefine((value, ctx) => {
    const present = fields.filter((f) => (value as Record<string, unknown>)[f] !== undefined);
    if (!allowed.has(keyOf(present)))
      ctx.addIssue({ code: "custom", message: refusal.message, path: refusal.path ?? [] });
  });
  fieldSets.add(checked, { sets });
  return checked;
}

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
  // Each refusal stops the checks after it, so a time zone gets one sentence, not two.
  .min(1, { error: "Choose a time zone.", abort: true })
  .max(64, { error: "Choose a time zone such as Europe/London.", abort: true })
  .refine(isTimeZone, "Choose a time zone such as Europe/London.");
