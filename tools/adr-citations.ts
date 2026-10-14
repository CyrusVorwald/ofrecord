/**
 * `pnpm adr-citations`: every citation of an architecture decision record resolves
 * (docs/adr/README.md). Across the repository's text files, but the paths that keep the numbers
 * they were written with (tools/lib/adr-references.ts, `historical`):
 *
 * - each "ADR NNNN" names a record in docs/adr, and a link it is the text of points at that record;
 * - each section it names ("ADR 0014, section 4") is a numbered section of that record, and each
 *   named part ("ADR 0014, Who is signed in") is a heading or a bold lead-in of it;
 * - each record file named, as a path or a link, exists, and a link's number is its file's;
 * - a title a heading cites ("## ADR 0010: Public registries…", and the index's Title column) is the record's own;
 * - every relative link inside docs/adr resolves.
 *
 * A record renumbered leaves its old number pointing at another record, which git cannot see as a
 * conflict; this is the check that sees it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { mentions, paths, repositoryFiles, textOf } from "./lib/adr-references.ts";

const DIR = "docs/adr";

interface Record {
  file: string;
  title: string;
  sections: Set<string>;
  /** Headings and bold lead-ins, lowercased, without a section's number. */
  parts: string[];
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[`*]/g, "")
    .replace(/[.:]+$/, "")
    .trim();

function readRecord(file: string): Record {
  const text = readFileSync(join(DIR, file), "utf8");
  const title = /^# ADR \d{4}: (.+)$/m.exec(text)?.[1]?.trim() ?? "";
  const headings = [...text.matchAll(/^#{2,4} (?:(\d+)\. )?(.+)$/gm)];
  const lead = [...text.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => plain(m[1] ?? ""));
  return {
    file,
    title,
    sections: new Set(headings.flatMap((m) => (m[1] ? [m[1]] : []))),
    parts: [...headings.map((m) => plain(m[2] ?? "")), ...lead],
  };
}

const records = new Map<string, Record>(
  readdirSync(DIR)
    .filter((f) => /^\d{4}-.+\.md$/.test(f))
    .map((f) => [f.slice(0, 4), readRecord(f)]),
);

const problems: string[] = [];
const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Problems with one mention: a number with no record, a link elsewhere, a section or a part it lacks. */
function mentionProblems(m: ReturnType<typeof mentions>[number]): string[] {
  const missing = m.numbers.filter((n) => !records.has(n));
  if (missing.length) return [`no record ${missing.join(", ")} (${m.text.trim()})`];
  const record = records.get(m.numbers[0] ?? "") as Record;
  if (m.numbers.length > 1) return [];
  const out: string[] = [];
  const linked = m.link && /(\d{4})-[a-z0-9-]+\.md/.exec(m.link);
  if (linked && linked[0] !== record.file)
    out.push(`"ADR ${m.numbers[0]}" links to ${linked[0]}, not ${record.file}`);
  for (const s of m.sections)
    if (!record.sections.has(s)) out.push(`ADR ${m.numbers[0]} has no section ${s}`);
  if (m.named) {
    const named = plain(m.named);
    if (!record.parts.some((p) => p.startsWith(named)) && !plain(record.title).startsWith(named))
      out.push(`ADR ${m.numbers[0]} has no part "${m.named}"`);
  }
  return out;
}

/** Problems with the titles a heading cites as "ADR NNNN: Title". */
function titleProblems(text: string): [number, string][] {
  return [...text.matchAll(/^#+ ADR (\d{4}): ([^\n]+)/gm)].flatMap((m): [number, string][] => {
    const record = records.get(m[1] ?? "");
    const cited = (m[2] ?? "").trim();
    return record && cited !== record.title
      ? [[m.index, `ADR ${m[1]}'s title is "${record.title}", not "${cited}"`]]
      : [];
  });
}

/** The index's rows: each number's link is its file, and its title the record's own. */
function indexProblems(readme: string): string[] {
  const index = readme.slice(0, readme.indexOf("## Former numbers"));
  const rows = [...index.matchAll(/^\| \[(\d{4})\]\(([^)]+)\) \| ([^|]+) \|/gm)];
  const out = rows.flatMap((m) => {
    const record = records.get(m[1] ?? "");
    if (!record) return [`index: no record ${m[1]}`];
    return [
      ...(m[2] === record.file ? [] : [`index: ${m[1]} links to ${m[2]}`]),
      ...((m[3] ?? "").trim() === record.title
        ? []
        : [`index: ${m[1]}'s title is "${record.title}"`]),
    ];
  });
  const listed = new Set(rows.map((m) => m[1]));
  for (const n of records.keys()) if (!listed.has(n)) out.push(`index: ADR ${n} is not listed`);
  return out;
}

/** Relative links in a record or the index that point at nothing. */
function linkProblems(file: string, text: string): [number, string][] {
  return [...text.matchAll(/\]\(((?:\.\.?\/)?[\w./-]+\.(?:md|ts|json))(?:#[^)]*)?\)/g)].flatMap(
    (m): [number, string][] => {
      const target = normalize(join(dirname(file), m[1] ?? ""));
      return existsSync(target) ? [] : [[m.index, `link to ${m[1]}, which does not exist`]];
    },
  );
}

for (const file of repositoryFiles()) {
  const whole = textOf(file);
  if (whole === null) continue;
  const insideAdr = file.startsWith(`${DIR}/`);
  // The index's Former numbers table names former records on purpose.
  const cut = file === `${DIR}/README.md` ? whole.indexOf("## Former numbers") : -1;
  const text = cut === -1 ? whole : whole.slice(0, cut);
  const at = (index: number, problem: string) =>
    problems.push(`${file}:${lineOf(text, index)}: ${problem}`);
  for (const m of mentions(text)) for (const p of mentionProblems(m)) at(m.index, p);
  for (const p of paths(text, insideAdr)) {
    if (!existsSync(join(DIR, p.file))) at(p.index, `no record file ${p.file}`);
    else if (p.linkText && p.linkText !== p.number)
      at(p.index, `link text ${p.linkText} points at ${p.file}`);
  }
  for (const [index, p] of titleProblems(text)) at(index, p);
  if (insideAdr) for (const [index, p] of linkProblems(file, whole)) at(index, p);
}
for (const p of indexProblems(readFileSync(join(DIR, "README.md"), "utf8")))
  problems.push(`${DIR}/README.md: ${p}`);

for (const p of problems) console.error(p);
if (problems.length > 0) {
  console.error(`adr-citations: ${problems.length} citation(s) do not resolve.`);
  process.exit(1);
}
console.log(`adr-citations: every citation of the ${records.size} records resolves.`);
