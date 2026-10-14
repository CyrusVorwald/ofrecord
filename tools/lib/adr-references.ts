/**
 * How the repository cites its architecture decision records, read and rewritten in one place for
 * `tools/adr-renumber.ts` and `tools/adr-citations.ts` (docs/adr/README.md, Former numbers).
 *
 * A mention is "ADR" or "ADRs" and one number or a list of them ("ADRs 0010, 0014, and 0015"),
 * where a code comment may wrap the line between the word and the number. A single number may be a
 * link's text ("[ADR 0018](docs/adr/0018-….md)"), and may be followed by its sections
 * (", section 5", " (sections 3 and 5)") or a named part (", Who is signed in"). A path is a
 * record's file name, as a link target or written out (`docs/adr/0018-….md`), and a link whose text
 * is a bare number names that record.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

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
const bareLinkPattern = () => /\[(\d{4})\]\(((?:[\w.-]*\/)*)((\d{4})-[a-z0-9-]+\.md)/g;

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

/** Where a former section went: a section of the new record, or another record and maybe a section. */
export interface SectionTarget {
  record?: string;
  section?: string;
}

export interface Former {
  number: string;
  file: string;
  title: string;
  to: string;
  toFile: string;
  /** The section of `to` the whole former record became, when it became one. */
  toSection?: string;
  sections: Record<string, SectionTarget>;
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

function sectionMap(cell: string): Record<string, SectionTarget> {
  const out: Record<string, SectionTarget> = {};
  for (const part of cell.split(";")) {
    const m = /^\s*(\d+)\s*→\s*(?:(\d{4})(?:, section (\d+))?|(\d+))\s*$/.exec(part);
    if (!m?.[1]) continue;
    out[m[1]] = m[2]
      ? { record: m[2], ...(m[3] ? { section: m[3] } : {}) }
      : { section: m[4] ?? "" };
  }
  return out;
}

/**
 * The table under "Former numbers" in docs/adr/README.md: the former number, its file in
 * backquotes, its title, where it is now as a link with an optional section, and where its cited
 * sections went.
 */
export function formerTable(readme: string): Former[] {
  const at = readme.indexOf("## Former numbers");
  if (at === -1) throw new Error('The ADR index has no "## Former numbers" section.');
  const rows = readme
    .slice(at)
    .split("\n")
    .filter((l) => /^\|\s*\d{4}\s*\|/.test(l));
  return rows.map((line) => {
    const [number = "", file = "", title = "", now = "", sections = ""] = cells(line);
    const link = /\[(\d{4})\]\(((\d{4})-[a-z0-9-]+\.md)\)(?:, section (\d+))?/.exec(now);
    if (!link?.[1] || !link[2]) throw new Error(`Former ${number}: "Now" names no record.`);
    return {
      number,
      file: file.replace(/`/g, ""),
      title,
      to: link[1],
      toFile: link[2],
      ...(link[4] ? { toSection: link[4] } : {}),
      sections: sectionMap(sections),
    };
  });
}

/** "0003", "0003 and 0009", "0003, 0009, and 0011". */
const listText = (numbers: string[]): string =>
  numbers.length <= 2
    ? numbers.join(" and ")
    : `${numbers.slice(0, -1).join(", ")}, and ${numbers.at(-1)}`;

export interface Rewrite {
  text: string;
  count: number;
  /** References the table could not rewrite alone, for a person to finish. */
  unresolved: string[];
}

interface Lookup {
  byNumber: Map<string, Former>;
  /** Each record's file now, by its number now. */
  fileNow: Map<string, string>;
}

/** The link a single number is the text of, pointed at `record`'s file now. */
const linkTo = (m: Mention, record: string, lookup: Lookup): string =>
  m.link?.replace(/\d{4}-[a-z0-9-]+\.md/, lookup.fileNow.get(record) ?? "$&") ?? "";

/** A mention of several numbers: each through the table, once each. */
function rewriteList(m: Mention, lookup: Lookup): string {
  const now = [...new Set(m.numbers.map((n) => lookup.byNumber.get(n)?.to ?? n))];
  const named = m.named ? m.text.slice(m.text.lastIndexOf(", ")) : "";
  return `ADR${now.length > 1 ? "s" : ""} ${listText(now)}${m.sectionsText ?? ""}${named}`;
}

type Sections = { record: string; text: string } | { unresolved: string };

/** A single number's sections, through the table: the record they went to and the text naming them. */
function rewriteSections(m: Mention, f: Former): Sections {
  const targets = m.sections.map((s) => f.sections[s] ?? { section: s });
  const records = new Set(targets.map((t) => t.record ?? f.to));
  if (records.size > 1)
    return { unresolved: `${m.text} (its sections went to ${[...records].join(" and ")})` };
  const record = [...records][0] as string;
  const kept = targets.flatMap((t) => (t.section === undefined ? [] : [t.section]));
  const written = m.sectionsText ?? "";
  if (kept.length === 0)
    return written.includes("(")
      ? { unresolved: `${m.text} (its sections are a whole record now)` }
      : { record, text: "" };
  let i = 0;
  const replaced = written.replace(/\d+/g, () => kept[Math.min(i++, kept.length - 1)] as string);
  return {
    record,
    text: new Set(kept).size === 1 ? replaced.replace(/sections( \d+).*$/s, "section$1") : replaced,
  };
}

/** One mention, rewritten through the table; `next` is the character after it; null when it cannot be. */
function rewriteMention(m: Mention, lookup: Lookup, next: string): string | { unresolved: string } {
  const formers = m.numbers.map((n) => lookup.byNumber.get(n));
  if (formers.every((f) => f === undefined)) return m.text;
  if (m.numbers.length > 1) return rewriteList(m, lookup);
  const f = formers[0] as Former;
  const head = `ADR${m.plural ? "s" : ""}${m.gap}`;
  if (m.sections.length === 0) {
    const whole =
      f.toSection && !next.startsWith("'") && !m.named ? `, section ${f.toSection}` : "";
    const named = m.named ? m.text.slice(m.text.lastIndexOf(", ")) : "";
    return `${head}${f.to}${linkTo(m, f.to, lookup)}${whole}${named}`;
  }
  const done = rewriteSections(m, f);
  if ("unresolved" in done) return done;
  return `${head}${done.record}${linkTo(m, done.record, lookup)}${done.text}`;
}

/** `text` with every reference to a former record rewritten through the table. */
export function rewrite(text: string, table: Former[], insideAdr = false): Rewrite {
  const lookup: Lookup = {
    byNumber: new Map(table.map((f) => [f.number, f])),
    fileNow: new Map(table.map((f) => [f.to, f.toFile])),
  };
  const byFile = new Map(table.map((f) => [f.file, f]));
  const unresolved: string[] = [];
  let count = 0;
  // A mention's own link is pointed at the file now in the first pass, so the path pass after it
  // finds no former file name there: the only one a file now shares is its own.
  let out = text.replace(mentionPattern(), (...args: unknown[]) => {
    const index = args.at(-2) as number;
    const m = mentionOf(args.slice(0, 7) as string[], index);
    const done = rewriteMention(m, lookup, text.charAt(index + m.text.length));
    if (typeof done !== "string") {
      unresolved.push(done.unresolved);
      return m.text;
    }
    if (done !== m.text) count++;
    return done;
  });
  out = out.replace(bareLinkPattern(), (whole, _n: string, dir: string, file: string) => {
    const f = byFile.get(file);
    if (!f || (!insideAdr && !dir.includes("adr/"))) return whole;
    count++;
    return `[${f.to}](${dir}${f.toFile}`;
  });
  out = out.replace(pathPattern(), (whole, before: string, file: string) => {
    const f = byFile.get(file);
    if (!f || f.file === f.toFile || (before === "](" && !insideAdr)) return whole;
    count++;
    return `${before}${f.toFile}`;
  });
  return { text: out, count, unresolved };
}

/** Paths that keep the numbers they were written with: applied migrations, baselines' reasons, released API snapshots. */
export const historical = [
  /^packages\/db\/migrations\//,
  /^tools\/[\w-]+-baseline\.json$/,
  /^apps\/api\/openapi\//,
  // These tools' own examples of the forms they read.
  /^tools\/(lib\/)?adr-(references|renumber|citations)(\.test)?\.ts$/,
];

/** The repository's tracked and new text files, by path from the root. */
export function repositoryFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return listed
    .split("\n")
    .filter((p) => p && !historical.some((h) => h.test(p)))
    .filter((p) => !/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|zip|gz|br|docx|xlsx)$/i.test(p));
}

/** A file's text, or null for a file that is gone or binary. */
export function textOf(path: string): string | null {
  try {
    const text = readFileSync(path, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}
