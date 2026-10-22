import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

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
