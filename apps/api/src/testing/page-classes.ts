import { pageCss } from "../page-style.ts";

/**
 * The classes a rendered server page uses that its stylesheet does not define, so a template's new
 * class is caught before it ships unstyled; `group/` and `peer/` mark an element for another's
 * selector and style nothing themselves.
 */

/** Every class selector in the stylesheet, unescaped: `.hover\:bg-muted` is `hover:bg-muted`. */
const selectors = new Set(
  [...pageCss.matchAll(/\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[\w-])+)/g)].map((m) =>
    (m[1] as string).replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g, (_, hex, ch) =>
      hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : ch,
    ),
  ),
);
const marker = /^(?:group|peer)\//;
const decode = (value: string) =>
  value
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");

/** Every class on the page's elements, decoded. */
export const classesOf = (page: string): string[] =>
  [...page.matchAll(/ class="([^"]*)"/g)].flatMap((m) => decode(m[1] as string).split(/\s+/));

/** The page's classes the stylesheet does not define. */
export const undefinedClasses = (page: string): string[] =>
  classesOf(page).filter((c) => c && !marker.test(c) && !selectors.has(c));
