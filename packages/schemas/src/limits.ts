/**
 * A cap is never lowered below data already stored: lowering one first checks stored definitions
 * and Views against it (a query or a data migration), because API responses are checked against
 * the capped schemas (DECISIONS.md, the request-maxima entry; runtime R5-1).
 */
/** Limits a browser reads as plain data, with no zod, and the server enforces. */

/** The longest comment, in characters: a comment is a remark, and a longer text is a document. */
export const COMMENT_MAX = 10_000;

/** The longest reason given to submit past a held Check, in characters. */
export const CHECK_REASON_MAX = 2000;

/** The longest ask a reviewer words on a Return, as long as a Check's advice, and the most asks one Return carries. */
export const ASK_TEXT_MAX = 300;
export const ASKS_MAX = 50;
/** An unsent comment, reason, or list of asks kept for its writer; room for the longest of them. */
export const UNSENT_TEXT_MAX = 20_000;
/**
 * An editor's unsaved draft of a definition's next version, kept for its writer as unsent words are
 * (wave 7, AU-11): JSON, so room for ten times the largest definition the demo holds.
 */
export const VERSION_DRAFT_MAX = 200_000;

/**
 * Every list and map a request carries has a maximum (runtime R5-1), so an oversized one is refused
 * at once with one problem rather than read item by item. Each is set at least ten times above the
 * largest of its kind in the templates, the demo and the fixtures (measured 2026-10-28, in
 * brackets). The maxima bound requests and the responses checked against the same schemas; a
 * stored definition or View is read with none (`StoredProcessDefinition`).
 */
/** A definition's parts (requirements, stages, milestones, tables) and their lists [21]. */
export const DEFINITION_LIST_MAX = 300;
/** A decision table's rules [11]. */
export const TABLE_ROWS_MAX = 1000;
/** The values a test matches or a Check expects [5]. */
export const CHOICES_MAX = 1000;
/**
 * The options a select offers, a Form field's or an Attribute's [5] (owner, 2026-10-29): room for a
 * list such as the 3,143 US counties. A stored select is read without it (`StoredOptions`).
 */
export const OPTIONS_MAX = 5000;
/** A form's fields [24]. */
export const FORM_FIELDS_MAX = 300;
/** A request's values by name: an Attribute's settings, a Record's or form's values [17]. */
export const VALUES_MAX = 1000;
/**
 * A list of ids or names a request sets: the people asked, a people policy's members, the columns
 * shown. A bulk list of ids, which a request reads or acts on, keeps its own smaller cap (200 a
 * page, 100 holds).
 */
export const IDS_MAX = 500;
/**
 * The current Evidence items a Case may hold (owner, 2026-10-29): adding one past it is refused, and
 * a decision cites every current item, so `evidence_ids` takes as many and no more.
 */
export const EVIDENCE_PER_CASE_MAX = 1000;
/**
 * How deeply a request's JSON may nest inside a recursive part, such as a Requirement's
 * `appliesWhen` or a case filter: past it the parse would overflow the stack (runtime R5-1). Deep
 * enough for 30 levels of `all` or `not`; System.Text.Json's default is 64 too.
 */
export const NESTING_MAX = 64;
/**
 * How deeply any request body may nest (runtime R5-1), checked once on every channel before
 * anything else reads it: far above a real body, a rich-text document's included, and far below
 * the 6,000 or so levels where `JSON.stringify` and the idempotency hash overflow.
 */
export const BODY_NESTING_MAX = 256;
/** What a body nested deeper than that is told. */
export const BODY_TOO_DEEP = `This nests too deeply: at most ${BODY_NESTING_MAX} levels.`;

/**
 * Request bodies, per surface (docs/api-surface.md, REST conventions): `/api`, where files never
 * pass since they go to storage by signed URL; a form, on `/auth`, the web app, and the emailed
 * resend and access-code forms; an emailed form that carries one long text, the comment and "I
 * can't do this", whose every character of that text may take twelve bytes once UTF-8 and
 * form-encoded; a decision without a file, which takes that and every evidence item it cites
 * (`EMAIL_DECISION_LIMIT`; a decision's reason is as long as a comment, quality api D-3; a form
 * with every ask ticked at full length besides a full reason may still pass it, which no page
 * sends); and a file added from the emailed page, with the form around it.
 */
export const API_BODY_LIMIT = 4 * 1024 * 1024;
export const FORM_BODY_LIMIT = 64 * 1024;
export const EMAIL_COMMENT_LIMIT = COMMENT_MAX * 12 + FORM_BODY_LIMIT;

/**
 * The largest PDF the product reads: the server extracts no text from a larger one, and the web app
 * draws none, since a reader's browser would hold it about three times over.
 */
export const MAX_PDF_READ_BYTES = 64 * 1024 * 1024;

/** The largest file one upload may carry, refused before any of its bytes move (docs/api-surface.md). */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

/** The largest file the emailed page takes, refused before any of its bytes move. */
export const EMAIL_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;
/**
 * The emailed page's decision form: each cited item an id the page posts back (`evidence_id=<id>&`
 * is 49 bytes form-encoded, a multipart part with its boundary about 130, so 160 each), with the
 * reason as the comment form takes it. A decision with a file takes the file as well.
 */
export const EMAIL_DECISION_LIMIT = EVIDENCE_PER_CASE_MAX * 160 + EMAIL_COMMENT_LIMIT;
export const EMAIL_UPLOAD_LIMIT = EMAIL_UPLOAD_MAX_BYTES + EMAIL_DECISION_LIMIT;

/** The longest name a file is stored under. */
export const MAX_NAME_LENGTH = 255;

/** A file's name as stored: no control characters, trimmed, at most 255 keeping its extension. */
export function fileName(raw: string): string {
  const name = raw.replace(/\p{Cc}/gu, "").trim();
  if (name.length <= MAX_NAME_LENGTH) return name || "file";
  const extension = /\.[^.\s]{1,10}$/.exec(name)?.[0] ?? "";
  return `${name
    .slice(0, MAX_NAME_LENGTH - extension.length)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}${extension}`;
}

/**
 * The largest spreadsheet an import reads, in bytes of UTF-8 (wave 7, OR-7): its text sent as JSON
 * at most doubles, so it always fits the API's body, and the import names its own limit.
 */
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The most values one import writes (records-lists R3-S1): rows that write by the columns mapped,
 * measured so its one transaction stays under about 60 seconds, the longest any import holds the
 * records it updates. A larger file is split, or fewer of its columns mapped. 30,000 while each
 * value's insert checked its owner and Attribute row by row, about 1 ms a value; 300,000 once the
 * table checks them once a statement (migration 0149, eow-b, 29 October): 3,000 rows of 100 columns
 * applied in 14 and 28 s, and 5,000 of 100 in 37 and 79 s, a run under load taking twice as long.
 */
export const IMPORT_MAX_CELLS = 300_000;

/** Why an import writing `rows` rows by `columns` mapped columns is too large, or null. */
export function importTooLarge(rows: number, columns: number): string | null {
  const cells = rows * Math.max(1, columns);
  if (cells <= IMPORT_MAX_CELLS) return null;
  const each = Math.max(1, Math.floor(IMPORT_MAX_CELLS / Math.max(1, columns)));
  const n = (v: number) => v.toLocaleString("en-US");
  return `This import writes ${n(cells)} values, and one import writes at most ${n(IMPORT_MAX_CELLS)}. Split the file into parts of ${n(each)} rows or fewer, or map fewer columns.`;
}

/**
 * How many rows a list's CSV is answered at once with (wave 7, RL-1; export-standard.md): Linear's
 * at-once ceiling. A longer list is built in the background as an export, and one longer than
 * `LIST_EXPORT_MAX_ROWS` is refused, never cut short.
 */
export const LIST_EXPORT_SYNC_ROWS = 2000;
/** The most rows a list's CSV holds, in the background; ten times ServiceNow's default. */
export const LIST_EXPORT_MAX_ROWS = 100_000;
/** How many list exports one person may ask for in a minute. */
export const LIST_EXPORTS_PER_MINUTE = 10;
/**
 * The most rows a selection names (second review N9): what a request carries well inside its
 * size limit; a selection past `LIST_EXPORT_SYNC_ROWS` is built in the background as a list is.
 */
export const LIST_EXPORT_MAX_PICKED = 50_000;

/** The most records one `update-records` changes: a list's bulk edit, and its Undo (records-lists RL-7). */
export const UPDATE_RECORDS_MAX = 200;
