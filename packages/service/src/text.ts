/**
 * Small text helpers the service shares: HTML escaping for the pages and documents it writes and
 * the shape of an id.
 */

/** Text safe inside HTML element content and quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a string is a UUID of any version, in either case. */
export const isUuid = (value: string): boolean => uuidPattern.test(value);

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
