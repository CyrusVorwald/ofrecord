/**
 * Small text helpers the service shares: HTML escaping for the pages and documents it writes, and
 * text bound for a mail header. An id's shape is schemas' `isRowId`.
 */
import { isRowId } from "@ofrecord/schemas/uuid";

/**
 * schemas' one UUID test under its older name, for email/landing.ts (held) and
 * testing/audit-scenario.ts (another lane's folder) until each imports `isRowId` itself; nothing
 * else may import it.
 */
export const isUuid = isRowId;

/** Text safe inside HTML or XML element content and quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const escaped: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/**
 * `escapeHtml` undone, for tests that read a page's text and attribute values: the five references
 * it writes, in one pass, so `&amp;lt;` stays the text `&lt;`.
 */
export function unescapeHtml(html: string): string {
  return html.replace(/&(?:amp|lt|gt|quot|#39);/g, (reference) => escaped[reference] ?? reference);
}

/**
 * Text bound for a mail header, on one line in the order it was written: without the control
 * characters that could end the header (CR, LF, and NEL among them), the Unicode line and paragraph
 * separators, the bidirectional controls and marks (U+061C, U+200E, U+200F, U+202A to U+202E,
 * U+2066 to U+2069), the byte-order mark, and zero-width spaces. The zero-width joiner stays, since
 * emoji are written with it.
 */
export const headerText = (text: string): string =>
  text.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
