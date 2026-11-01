/**
 * `pnpm doc-paths`: every file path docs/client-architecture.md and docs/client/*.md name exists
 * (quality web R1-3). A path is a word with a file's extension, in code or prose, or a relative
 * link's target:
 *
 * - a link resolves from the file it is in;
 * - a path with a folder counts when a tracked file is it or ends with it, since the docs write
 *   `src/lib/brief.ts` for apps/web's;
 * - a bare file name counts when exactly one tracked file has that name.
 *
 * A bare name is a path only in code: in prose, "pdf.js" is a library. Addresses (`/settings`),
 * URLs, link targets with a scheme (`actor:<id>`) and patterns (`{id}`, `*`) are not paths. A file renamed or deleted
 * leaves the doc naming nothing; this is the check that sees it.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { trackedFiles } from "./lib/files.ts";

const EXT = "(?:tsx?|mts|mjs|js|md|json|css|ya?ml|sql|html|toml|sh)";
/** A path-like word: letters, digits, and `_.$@-`, folders by `/`, ending in a file's extension. */
const PATH = new RegExp(
  `(?<![\\w/.$@{*-])(?:\\.\\.?/)*[\\w$@-][\\w.$@-]*(?:/[\\w.$@-]+)*\\.${EXT}(?![\\w/{*-])`,
  "g",
);
const LINK = /\]\(((?![a-z][\w+.-]*:|#)[^)\s#]+)(?:#[^)]*)?\)/g;
const URL = /\bhttps?:\/\/\S+/g;

export interface Unresolved {
  line: number;
  path: string;
}

/** The paths `text`, the content of `file`, names that no file in `tracked` holds. */
export function unresolved(file: string, text: string, tracked: string[]): Unresolved[] {
  const all = new Set(tracked);
  const byName = new Map<string, number>();
  for (const t of tracked) byName.set(basename(t), (byName.get(basename(t)) ?? 0) + 1);
  const exists = (path: string) =>
    path.includes("/")
      ? all.has(normalize(join(dirname(file), path))) ||
        tracked.some((t) => t === path || t.endsWith(`/${path}`))
      : byName.get(path) === 1;
  return text.split("\n").flatMap((raw, i) => {
    const links = [...raw.matchAll(LINK)].map((m) => m[1] ?? "");
    const badLinks = links.filter((link) => !all.has(normalize(join(dirname(file), link))));
    return [...badLinks, ...namedPaths(raw).filter((path) => !exists(path))].map((path) => ({
      line: i + 1,
      path,
    }));
  });
}

/** The paths a line names outside its links: any with a folder, and a bare name in code. */
function namedPaths(line: string): string[] {
  // Links are checked whole; what is left is code and prose.
  const rest = line.replace(LINK, "]()").replace(URL, "");
  const code = new Set(
    [...rest.matchAll(/`[^`]*`/g)].flatMap((c) => [...c[0].matchAll(PATH)].map((m) => m[0])),
  );
  return [...rest.matchAll(PATH)]
    .map((m) => m[0])
    .filter((path) => path.includes("/") || code.has(path));
}

/** "file:line: path" for each path the client docs name that does not exist. */
export function docPathProblems(): string[] {
  const tracked = trackedFiles();
  const docs = trackedFiles("docs/client-architecture.md", "docs/client/*.md");
  return docs.flatMap((file) =>
    unresolved(file, readFileSync(file, "utf8"), tracked).map(
      (u) => `${file}:${u.line}: ${u.path} does not exist`,
    ),
  );
}

if (import.meta.main) {
  const problems = docPathProblems();
  for (const p of problems) console.error(p);
  if (problems.length > 0) {
    console.error(`doc-paths: ${problems.length} path(s) the client docs name do not exist.`);
    process.exit(1);
  }
  console.log("doc-paths: every file path the client docs name exists.");
}
