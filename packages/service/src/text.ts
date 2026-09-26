/**
 * Small text helpers the service shares: HTML escaping for the pages and documents it writes, the
 * shape of an id, and the one string order that never depends on a locale.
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

/** Compares strings by UTF-16 code unit, as `package.json` and every package list order them. */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
