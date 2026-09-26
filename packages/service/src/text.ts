/**
 * Small text helpers the service shares: HTML escaping for the pages and documents it writes and
 * the shape of an id. The one string order, `byCodeUnit`, is the engine's.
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
