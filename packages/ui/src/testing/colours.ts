/// <reference types="node" />
import { readFileSync } from "node:fs";

/**
 * The colours a source file's class strings name that are not design tokens (theme.css): a
 * palette colour such as `bg-red-500`, or a colour the class spells out. Every double-quoted
 * string, a recipe's or a template's `class="..."`, is read as class names, so every variant
 * counts, not only the ones a component renders by default.
 * The recipes' test and the server pages' test both hold their sources to it.
 */
const theme = readFileSync(new URL("../styles/theme.css", import.meta.url), "utf8");
const tokens = new Set([...theme.matchAll(/--color-([\w-]+):/g)].map((m) => m[1]));

/** What follows a colour prefix without naming a colour: sizes, sides, widths, and keywords. */
const notColour =
  /^(?:\d.*|\[.*|xs|sm|base|lg|\d?xl|left|right|center|start|end|justify|balance|pretty|wrap|nowrap|clip-.*|none|hidden|solid|dashed|dotted|double|transparent|current|inherit|[tblrxy]|[se]|offset-.*|inset)$/;

export function coloursOutsideTheme(source: string): string[] {
  return [...source.matchAll(/"([^"]*)"/g)]
    .map((m) => m[1] as string)
    .flatMap((literal) => literal.split(/\s+/))
    .map((c) => c.split(":").at(-1) as string)
    .map((c) => /^-?(?:bg|text|border|ring|outline|fill|stroke)-(.+?)(?:\/\d+)?!?$/.exec(c)?.[1])
    .filter((v): v is string => v !== undefined && !notColour.test(v) && !tokens.has(v));
}
