import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The repository's tracked and new files that are not ignored, as CI's checkout holds them, by
 * path from the root, limited to `pathspecs` when given. A file unmerged mid-merge is listed once
 * per stage, so each is listed once, and a file deleted but not yet staged is left out.
 */
export function trackedFiles(...pathspecs: string[]): string[] {
  const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard", ...pathspecs], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(listed.split("\n"))].filter((f) => f && existsSync(f));
}

/** Every file under `dir` whose name matches, skipping the named directories. */
export function* files(
  dir: string,
  {
    match = /\.tsx?$/,
    skip = ["node_modules", "dist", ".output"],
  }: { match?: RegExp; skip?: string[] } = {},
): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skip.includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path, { match, skip });
    else if (match.test(entry.name)) yield path;
  }
}
