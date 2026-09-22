import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Every file under `dir` whose name matches, skipping the named directories. */
export function* files(
  dir: string,
  {
    match = /\.tsx?$/,
    skip = ["node_modules", "dist", ".output"],
  }: { match?: RegExp; skip?: string[] } = {},
): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (skip.includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path, { match, skip });
    else if (match.test(name)) yield path;
  }
}
