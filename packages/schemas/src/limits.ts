/** Limits a browser reads as plain data, with no zod, and the server enforces. */

/**
 * The largest PDF the product reads: the server extracts no text from a larger one, and the web app
 * draws none, since a reader's browser would hold it about three times over.
 */
export const MAX_PDF_READ_BYTES = 64 * 1024 * 1024;

/** The largest file one upload may carry, refused before any of its bytes move (docs/api-surface.md). */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

/** The largest file the emailed page takes, refused before any of its bytes move. */
export const EMAIL_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;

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
