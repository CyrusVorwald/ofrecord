/**
 * Text a model reads, with the characters that hide instructions taken out (wave 5 parity P-0c),
 * as GitHub's MCP server filters every title and body it returns
 * (`pkg/sanitize/sanitize.go`, `FilterInvisibleCharacters`): Unicode tag characters, bidirectional
 * controls and marks, zero-width and other hidden characters, and variation selectors that belong
 * to no visible character before them. Outside text is still marked as data in its own field; this
 * keeps a reader from being handed words they cannot see.
 */

const hidden = (c: number): boolean =>
  c === 0xe0001 ||
  (c >= 0xe0020 && c <= 0xe007f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2066 && c <= 0x2069) ||
  c === 0x200e ||
  c === 0x200f ||
  c === 0x061c ||
  c === 0x200b ||
  c === 0x200c ||
  c === 0x00ad ||
  c === 0xfeff ||
  c === 0x180e ||
  (c >= 0x2060 && c <= 0x2064);

const selector = (c: number): boolean =>
  (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);

/** One string with its invisible characters removed; clean text comes back as it was. */
export function visibleText(input: string): string {
  // Every character it removes is beyond ASCII.
  if (![...input].some((ch) => (ch.codePointAt(0) as number) > 0x7f)) return input;
  let out = "";
  // Whether the character before was one a variation selector may follow: kept, and visible.
  let anchor = false;
  for (const ch of input) {
    const c = ch.codePointAt(0) as number;
    if (hidden(c)) {
      anchor = false;
      continue;
    }
    if (selector(c)) {
      if (anchor) out += ch;
      anchor = false;
      continue;
    }
    out += ch;
    anchor = !/\s|\p{C}/u.test(ch);
  }
  return out;
}

/** Every string within a value, keys and values, filtered. */
export function visibleDeep<T>(value: T): T {
  if (typeof value === "string") return visibleText(value) as T;
  if (Array.isArray(value)) return value.map(visibleDeep) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [visibleText(k), visibleDeep(v)]),
  ) as T;
}
