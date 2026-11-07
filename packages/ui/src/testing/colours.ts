/// <reference types="node" />
import { readFileSync } from "node:fs";

/**
 * The colours a source file's class strings name that are not design tokens (theme.css): a
 * palette colour such as `bg-red-500`, or a colour the class spells out. Every double-quoted or
 * template string, a recipe's or a template's `class="..."`, is read as class names with its
 * substitutions left out, so every variant counts, not only the ones a component renders by default.
 */
const theme = readFileSync(new URL("../styles/theme.css", import.meta.url), "utf8");
const tokens = new Set([...theme.matchAll(/--color-([\w-]+):/g)].map((m) => m[1]));
/** The type sizes the theme adds to Tailwind's, `text-row`, which name a size and not a colour. */
const sizes = new Set([...theme.matchAll(/--text-([a-z\d]+):/g)].map((m) => m[1]));

/** What follows a colour prefix without naming a colour: sizes, sides, widths, blend modes, table borders, and keywords. */
const notColour =
  /^(?:\d.*|\[.*|xs|sm|base|lg|\d?xl|left|right|center|start|end|justify|balance|pretty|wrap|nowrap|clip-.*|none|hidden|solid|dashed|dotted|double|transparent|current|inherit|[tblrxy]|[se]|offset-.*|blend-.*|collapse|separate|inset)$/;

const classNames = (source: string) =>
  [...source.matchAll(/"([^"]*)"/g), ...source.matchAll(/`([^`]*)`/g)]
    .flatMap((m) => (m[1] as string).replace(/\$\{[^}]*\}/g, " ").split(/[\s"<>]+/))
    .map((c) => c.split(/:(?![^[]*\])/).at(-1) as string);

export function coloursOutsideTheme(source: string): string[] {
  return classNames(source)
    .map(
      (c) =>
        /^-?(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke)-(.+?)(?:\/[\w.]+)?!?$/.exec(
          c,
        )?.[1],
    )
    .filter(
      (v): v is string => v !== undefined && !notColour.test(v) && !tokens.has(v) && !sizes.has(v),
    );
}

/** Classes whose value is written in brackets, `h-[42px]` or `[color:red]`, rather than a token. */
export const arbitraryValues = (source: string): string[] =>
  classNames(source).filter((c) => /^-?[\w-]*\[[^\]]+\]!?$/.test(c));

/**
 * Focus rings a reader can miss (AX-3): any class naming the `ring` token with an opacity, whatever
 * its prefix, and any other ring colour with an opacity under a focus variant (`focus-visible:`,
 * `focus-within:`, `has-[:focus-visible]:`). A ring that is not focus, such as an invalid field's at
 * rest or a card's edge (`ring-foreground/10`), may stay faint.
 */
export const faintFocusRings = (source: string): string[] =>
  source.split(/[\s"'`]+/).filter((word) => {
    const at = /(?:^|:)(?:ring|outline)-[a-z][\w-]*\/[\w.]+!?$/.exec(word);
    if (!at || word.includes("ring-offset-")) return false;
    const named = at[0].replace(/^:/, "");
    return named.startsWith("ring-ring/") || named.startsWith("outline-ring/")
      ? true
      : word.slice(0, at.index).includes("focus");
  });

/** Each quoted or template string in a source, a recipe's or a template's, its substitutions left out. */
const classStrings = (source: string) =>
  [
    ...source.matchAll(/"([^"]*)"/g),
    ...source.matchAll(/'([^']*)'/g),
    ...source.matchAll(/`([^`]*)`/g),
  ].map((m) => (m[1] as string).replace(/\$\{[^}]*\}/g, " "));

/**
 * A 44 px size, a hit area or a calendar cell under `max-md:`, through any chain of variants before
 * or after it (`dark:max-md:h-11`, `max-md:data-touch:h-11`).
 */
const widthKeyed =
  /(?:^|:)max-md:(?:[\w\-[\]=*&>.]*:)*(?:min-h-11|h-11|size-11|min-w-11|after:-inset-[\d.]+|\[--cell-size:[^\]]+\])!?$/;

/**
 * Tap sizes keyed to the width and not the pointer (interaction standard PH-3), where a tablet's
 * touch gets a desktop's 28 px and a narrow window's mouse a phone's 44. It catches two shapes in
 * any quoted or template string: a `max-md:` class, in any chain of variants, setting 44 px
 * (`min-h-11`, `h-11`, `size-11`, `min-w-11`), a hit area (`after:-inset-*`) or a calendar cell
 * (`[--cell-size:...]`), but not one inside the phone combobox sheet (`data-phone-sheet:`), which
 * is that sheet's layout; and the reversed pair within one string, 44 px by default and smaller
 * from md (`h-11 ... md:h-8`). It does not catch a pair split across `cn` arguments, a size made of
 * padding (`max-md:py-3`), or a class that only holds a control at its size (`max-md:items-center`,
 * `max-md:-my-2`): those would bring false positives, and a review against PH-3 covers them. A tap
 * size is `pointer-coarse:`.
 */
export function widthKeyedTapSizes(source: string): string[] {
  return classStrings(source).flatMap((classes) => {
    const words = classes.split(/\s+/).filter(Boolean);
    const keyed = words.filter((w) => widthKeyed.test(w) && !w.includes("data-phone-sheet:"));
    const reversed = words.flatMap((w) => {
      const size = /^(min-h|h|size|min-w)-11$/.exec(w)?.[1];
      if (!size) return [];
      return words
        .filter((m) => m.startsWith(`md:${size}-`) && m !== `md:${size}-11`)
        .map((m) => `${w} ${m}`);
    });
    return [...keyed, ...reversed];
  });
}
