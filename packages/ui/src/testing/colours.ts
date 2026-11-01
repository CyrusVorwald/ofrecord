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
