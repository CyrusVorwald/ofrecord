/**
 * An English name's plural, as a new object's plural name starts out (wave 7, authoring A6 and
 * A37): the last word made plural by the common rules, the rest kept. A guess the person may
 * change; it imports nothing, so the browser can use it.
 */
export function pluralOf(name: string): string {
  const trimmed = name.trim();
  const match = /^(.*?)([A-Za-z]+)$/.exec(trimmed);
  if (!match) return trimmed;
  const [, head = "", word = ""] = match;
  const lower = word.toLowerCase();
  if (/(s|x|z|ch|sh)$/.test(lower)) return `${head}${word}es`;
  if (/[^aeiou]y$/.test(lower)) return `${head}${word.slice(0, -1)}ies`;
  return `${head}${word}s`;
}
