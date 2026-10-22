/** Limits a browser reads as plain data, with no zod, and the server enforces. */

/** The longest comment, in characters: a comment is a remark, and a longer text is a document. */
export const COMMENT_MAX = 10_000;

/**
 * The longest search a person types, in characters: its own limit, though it equals a slug's
 * (`MAX_SLUG_LENGTH`), which the web's search fields still read.
 */
export const SEARCH_QUERY_MAX = 100;

/** The most fields a form an author saves holds, and the longest label one of them has. */
export const FORM_FIELDS_MAX = 200;
export const FORM_LABEL_MAX = 200;

/** The most capture rules a process's meeting settings hold. */
export const CAPTURE_RULES_MAX = 20;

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
 * Request bodies, per surface (docs/api-surface.md, REST conventions): `/api`, where files never
 * pass since they go to storage by signed URL; a form, on `/auth`, the web app, and the emailed
 * decision and resend forms; the emailed comment form, whose every character may take twelve bytes
 * once UTF-8 and form-encoded; and a file added from the emailed page, with the form around it.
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
export const EMAIL_UPLOAD_LIMIT = EMAIL_UPLOAD_MAX_BYTES + FORM_BODY_LIMIT;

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
