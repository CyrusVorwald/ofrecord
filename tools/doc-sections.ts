/**
 * `pnpm doc-sections`: every reference that names a section of a client doc names one that is there
 * (quality web R1-3, web-0b). A reference is a client doc's path, then ", " and a name:
 * "docs/client-architecture.md, Read path", "[Lists](docs/client/lists.md), My work", or, inside
 * docs/client/, "[Lists](lists.md), My work". The name may run onto the next line of a comment.
 *
 * Each name is split at ", " and " and " before a capital; the parts up to the first that starts in
 * lower case are the sections named, and what follows is prose ("Drafts, says when it comes"). A
 * name that starts in lower case names no section ("the design tokens"). Each part must be a
 * heading of the file, the start of one, one of its comma-separated pieces, or a bold lead-in. A
 * bracketed suffix ("(wave 6)") must be the heading's own. A Markdown link may also be followed by a
 * colon and the sections, as the core's screen list writes them.
 *
 * `pnpm doc-sections` runs it from the repository root. A heading renamed or a section moved
 * leaves every reference to it naming nothing; this is the check that sees it.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { trackedFiles } from "./lib/files.ts";

/** A newline and a code comment's continuation prefix (`//`, ` *`), read as one space inside a name. */
const WRAP = String.raw`\n[ \t]*(?:\/\/|\*)[ \t]*`;
const NAME = String.raw`((?:[^;)|\n"\x60\]]|${WRAP})+)`;
const REFERENCE = new RegExp(
  String.raw`((?:\.\.\/)*(?:docs\/)?(?:client-architecture|client\/[a-z-]+)\.md|(?<=\]\()[a-z-]+\.md)(\)?)(?:, |(?<=\))(: ))${NAME}`,
  "g",
);

export interface Target {
  headings: string[];
  labels: string[];
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/[`*]/g, "")
    .replace(/[.:]+$/, "")
    .trim();

/** Whether `name` starts with `start`, ending where a word ends: "R" is no start of "read path". */
const startsWords = (name: string, start: string) =>
  name.startsWith(start) && !/\w/.test(name.charAt(start.length));

/** A doc's `## ` headings and bold lead-ins. */
export function targetOf(text: string): Target {
  return {
    headings: [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1] ?? ""),
    labels: [...text.matchAll(/\*\*([^*]{2,80})\*\*/g)].map((m) => plain(m[1] ?? "")),
  };
}

/** The parts of a name that name sections; empty when the name is prose. */
export function namedParts(name: string): string[] {
  const parts = name
    .replace(/\s+/g, " ")
    .trim()
    .split(/,\s+(?:and\s+)?(?=\S)|\s+and\s+(?=[A-Z])/);
  const out: string[] = [];
  for (const p of parts) {
    if (!/^[A-Z]/.test(p)) break;
    out.push(p);
  }
  return out;
}

/** Whether the parts are sections of the target, the whole name first. */
export function resolves(name: string, target: Target): boolean {
  const spaced = name.replace(/\s+/g, " ").trim();
  // A bracketed suffix ("(wave 6)") is held to the heading's own: a heading that dropped it leaves
  // the reference naming nothing. The name stops before a closing bracket, so the suffix is open.
  const suffix = /\s*\(([A-Za-z][^()]*)\)?$/.exec(spaced);
  if (suffix && suffix.index > 0) {
    const bare = spaced.slice(0, suffix.index);
    const tail = `(${(suffix[1] ?? "").toLowerCase()}`;
    const last = plain(namedParts(bare).at(-1) ?? bare);
    const held = target.headings.some(
      (h) => h.toLowerCase().includes(tail) && plain(h).includes(last),
    );
    return held && resolves(bare, target);
  }
  const whole = plain(spaced);
  // The whole name is one heading when nothing after the heading names another part.
  const one = (h: string) => {
    const head = plain(h);
    if (startsWords(head, whole)) return true;
    return startsWords(whole, head) && !/^(,\s|\s+and\s+[A-Z])/.test(spaced.slice(head.length));
  };
  if (target.headings.some(one)) return true;
  const parts = namedParts(name);
  return parts.every((p) => {
    const q = plain(p);
    return (
      target.headings.some((h) => {
        const head = plain(h);
        return (
          startsWords(head, q) ||
          startsWords(q, head) ||
          head.split(/,\s+(?:and\s+)?|\s+and\s+/).includes(q)
        );
      }) || target.labels.some((l) => startsWords(l, q))
    );
  });
}

/** The doc a reference's path names, from the root, as `file` writes it. */
export function docOf(file: string, path: string): string {
  if (path.startsWith("docs/")) return path;
  if (/^(?:\.\.\/)*client(?:-architecture|\/)/.test(path) && !file.startsWith("docs/"))
    return `docs/${path.replace(/^(?:\.\.\/)*/, "")}`;
  if (file.startsWith("docs/")) return normalize(join(dirname(file), path));
  return `docs/${path}`;
}

export interface Problem {
  file: string;
  line: number;
  problem: string;
}

/** Whether a match is a reference: a bare "x.md)" link only inside docs/client, where the screen
 * files link each other, and a colon only after a Markdown link, as a screen list writes it:
 * "[Lists](client/lists.md): …". */
function isReference(file: string, text: string, m: RegExpMatchArray): boolean {
  const path = m[1] ?? "";
  if (!path.includes("client") && !file.startsWith("docs/client/")) return false;
  const at = m.index ?? 0;
  return !m[3] || text.slice(at - 2, at) === "](";
}

/** The references in `text`, the content of `file`, that do not resolve. */
export function referenceProblems(
  file: string,
  text: string,
  read: (doc: string) => string | null,
): Problem[] {
  const out: Problem[] = [];
  for (const m of text.matchAll(REFERENCE)) {
    const path = m[1] ?? "";
    if (!isReference(file, text, m)) continue;
    const name = (m[4] ?? "").replace(new RegExp(WRAP, "g"), " ");
    if (!namedParts(name).length) continue;
    const doc = docOf(file, path);
    const line = text.slice(0, m.index).split("\n").length;
    const body = read(doc);
    if (body === null) out.push({ file, line, problem: `${doc} does not exist` });
    else if (!resolves(name, targetOf(body)))
      out.push({
        file,
        line,
        problem: `${doc} has no section "${name.replace(/\s+/g, " ").trim()}"`,
      });
  }
  return out;
}

/** "file:line: problem" for each reference in the repository that names no section, and how many were read. */
export function docSectionProblems(): string[] {
  const cache = new Map<string, string | null>();
  const read = (doc: string) => {
    if (!cache.has(doc)) cache.set(doc, existsSync(doc) ? readFileSync(doc, "utf8") : null);
    return cache.get(doc) ?? null;
  };
  return (
    trackedFiles()
      .filter((f) => !/\.(png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|zip|gz|br|docx|xlsx)$/i.test(f))
      // This check's own examples of references that fail.
      .filter((f) => f !== "tools/doc-sections.test.ts")
      .flatMap((file) => {
        const text = readFileSync(file, "utf8");
        return text.includes(".md") ? referenceProblems(file, text, read) : [];
      })
      .map((p) => `${p.file}:${p.line}: ${p.problem}`)
  );
}

if (import.meta.main) {
  const problems = docSectionProblems();
  for (const p of problems) console.error(p);
  if (problems.length > 0) {
    console.error(`doc-sections: ${problems.length} reference(s) name no section.`);
    process.exit(1);
  }
  console.log("doc-sections: every section a reference names is there.");
}
