import { readdirSync } from "node:fs";
import { join } from "node:path";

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
