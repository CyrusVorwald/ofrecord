/** Adapter packages may be imported by one module only: the deployment profile loader (ADR 0006). */
import { readFileSync } from "node:fs";
import { files } from "./lib/files.ts";

const allowedFile = "apps/api/src/profile.ts";
const roots = ["apps", "packages"];
const failures: string[] = [];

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
