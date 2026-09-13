/** Adapter packages may be imported by one module only: the deployment profile loader (ADR 0006). */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const allowedFile = "apps/api/src/profile.ts";
const roots = ["apps", "packages"];
const failures: string[] = [];

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".output") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(name)) yield path;
  }
}

for (const root of roots) {
  for (const file of files(root)) {
    if (file === allowedFile || file.startsWith("packages/adapters/")) continue;
    const text = readFileSync(file, "utf8");
    if (/from\s+["']@ofrecord\/adapter-[^"']+["']/.test(text)) failures.push(file);
  }
}
if (failures.length) {
  console.error(`Adapter packages imported outside ${allowedFile}:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("adapter-imports: only the profile loader imports adapters");
