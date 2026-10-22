/**
 * How the repository cites its architecture decision records, read for `tools/adr-citations.ts`
 * (docs/adr/README.md).
 *
 * A mention is "ADR" or "ADRs" and one number or a list of them ("ADRs 0010, 0014, and 0015"),
 * where a code comment may wrap the line between the word and the number. A single number may be a
 * link's text ("[ADR 0018](docs/adr/0018-….md)"), and may be followed by its sections
 * (", section 5", " (sections 3 and 5)") or a named part (", Who is signed in"). A path is a
 * record's file name, as a link target or written out (`docs/adr/0018-….md`), and a link whose text
 * is a bare number names that record.
 */
import { readFileSync } from "node:fs";
import { trackedFiles } from "./files.ts";

/** A comment's continuation between "ADR" and its number: spaces, or a new line and its prefix. */
const GAP = String.raw`(?:[ \t]+|[ \t]*\n[ \t]*(?:\*|\/\/|--|#)?[ \t]*)`;
/** Four digits, never the year of a date ("2026-10-11"). */
const NUMBER = String.raw`\d{4}(?!-?\d)`;
const JOIN = `(?:,${GAP}(?:(?:and|or)${GAP})?|${GAP}(?:and|or)${GAP})`;
const LINK = String.raw`(\]\([^)\s]*\))?`;
const SECTIONS = String.raw`(,?${GAP}\(?sections?${GAP}\d+(?:${JOIN}\d+)*)`;
/** A named part: capitalised words up to punctuation, never "section" or the next "ADR". */
const NAMED = String.raw`(?:,[ \t]+(?!section|ADR)([A-Z][A-Za-z]*(?:[ \t]+[A-Za-z0-9][A-Za-z0-9-]*)*))`;

const mentionPattern = () =>
  new RegExp(
    String.raw`\bADR(s?)(${GAP})(${NUMBER}(?:${JOIN}${NUMBER})*)${LINK}(?:${SECTIONS}|${NAMED})?`,
    "g",
  );
/** A record's file name, written as a path under `adr/` or as a link target. */
const pathPattern = () => /((?:[\w.-]*\/)*adr\/|\]\()((\d{4})-[a-z0-9-]+\.md)/g;

export interface Mention {
  index: number;
  text: string;
  plural: boolean;
  gap: string;
  numbers: string[];
  /** The link the single number is the text of, from `](` to `)`. */
  link?: string;
  /** The sections as written, ", section 5". */
  sectionsText?: string;
  sections: string[];
  named?: string;
}

const mentionOf = (m: string[], index: number): Mention => ({
  index,
  text: m[0] ?? "",
  plural: m[1] === "s",
  gap: m[2] ?? " ",
  numbers: m[3]?.match(/\d{4}/g) ?? [],
  ...(m[4] ? { link: m[4] } : {}),
  ...(m[5] ? { sectionsText: m[5] } : {}),
  sections: m[5]?.match(/\d+/g) ?? [],
  ...(m[6] ? { named: m[6].replace(/\s+/g, " ").trim() } : {}),
});

/** Every mention of a record by number in `text`. */
export const mentions = (text: string): Mention[] =>
  [...text.matchAll(mentionPattern())].map((m) => mentionOf([...m], m.index));

export interface PathCitation {
  index: number;
  file: string;
  number: string;
  /** The number a link's text gives ("[0018]", "[ADR 0018]"), which must be the file's. */
  linkText?: string;
}

/** Every record file named in `text`, as a path or a link, outside `docs/adr` only under `adr/`. */
export function paths(text: string, insideAdr: boolean): PathCitation[] {
  const found: PathCitation[] = [];
  for (const m of text.matchAll(pathPattern())) {
    const before = m[1] ?? "";
    if (before === "](" && !insideAdr) continue;
    const label =
      before === "]("
        ? /\[(?:ADRs? )?(\d{4})$/.exec(text.slice(Math.max(0, m.index - 12), m.index))?.[1]
        : undefined;
    found.push({
      index: m.index + before.length,
      file: m[2] ?? "",
      number: m[3] ?? "",
      ...(label ? { linkText: label } : {}),
    });
  }
  return found;
}

/** Paths that keep the numbers they were written with: applied migrations, baselines' reasons, released API snapshots. */
const historical = [
  /^packages\/db\/migrations\//,
  /^tools\/[\w-]+-baseline\.json$/,
  /^apps\/api\/openapi\//,
  // These tools' own examples of the forms they read.
  /^tools\/(lib\/)?adr-(references|citations)(\.test)?\.ts$/,
];

/** The repository's tracked and new text files, by path from the root. */
export const repositoryFiles = (): string[] =>
  trackedFiles()
    .filter((p) => !historical.some((h) => h.test(p)))
    .filter((p) => !/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|zip|gz|br|docx|xlsx)$/i.test(p));

/** A file's text, or null for a file that is gone or binary. */
export function textOf(path: string): string | null {
  try {
    const text = readFileSync(path, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}
