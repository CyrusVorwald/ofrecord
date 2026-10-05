/**
 * Every installed production dependency must carry a permissive license (ADR 0007). SPDX expressions
 * are evaluated: every operand of AND must be allowed, one operand of OR suffices, and a parenthesised
 * expression fails closed. Recorded exceptions are pinned to a package and the exact license string;
 * a change to either fails the check.
 */
import { execSync } from "node:child_process";

const allowed = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Python-2.0",
  "CC-BY-4.0",
]);

/** Recorded exceptions: package -> exact license string. Rationale in ADR 0007. */
const exceptions: Record<string, string> = {
  "@fontsource-variable/geist": "OFL-1.1",
  lightningcss: "MPL-2.0",
  "lightningcss-darwin-arm64": "MPL-2.0",
  "lightningcss-darwin-x64": "MPL-2.0",
  "lightningcss-linux-x64-gnu": "MPL-2.0",
  "lightningcss-linux-arm64-gnu": "MPL-2.0",
  "lightningcss-linux-x64-musl": "MPL-2.0",
  "lightningcss-linux-arm64-musl": "MPL-2.0",
  "lightningcss-win32-x64-msvc": "MPL-2.0",
};

function expressionAllowed(expression: string): boolean {
  const e = expression.trim();
  if (/\bOR\b/i.test(e)) return e.split(/\s+OR\s+/i).some(expressionAllowed);
  if (/\bAND\b/i.test(e)) return e.split(/\s+AND\s+/i).every(expressionAllowed);
  return allowed.has(e);
}

const raw = execSync("pnpm licenses list --json --prod", {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
const byLicense = JSON.parse(raw) as Record<string, { name: string; versions: string[] }[]>;
const failures: string[] = [];
let count = 0;
for (const [license, packages] of Object.entries(byLicense)) {
  for (const p of packages) {
    count++;
    if (expressionAllowed(license)) continue;
    if (exceptions[p.name] === license) continue;
    failures.push(`${p.name}@${p.versions.join(",")}: ${license}`);
  }
}
if (count === 0) {
  console.error("licenses: pnpm listed no production packages");
  process.exit(1);
}
if (failures.length) {
  console.error(`Disallowed licenses:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`licenses: ${count} production packages, all allowed or recorded`);
