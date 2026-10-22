/**
 * Every installed dependency must carry a permissive license (ADR 0007): the production tree, and
 * the whole tree with the development tools. SPDX expressions are evaluated: every operand of AND
 * must be allowed, one operand of OR suffices, and a parenthesised expression fails closed.
 * Recorded exceptions are pinned to a package and the exact license string; a change to either
 * fails the check.
 */
import { execFileSync } from "node:child_process";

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
]);

/**
 * Recorded exceptions: package -> exact license string. Rationale in DECISIONS.md, the entry on
 * Values the ADRs rely on (ADR 0007), which allows CC-BY-4.0 for data files only, so each package
 * under it is named here.
 */
export const exceptions: Record<string, string> = {
  "caniuse-lite": "CC-BY-4.0",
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

/** Development tooling only, run unmodified and never in the production tree (DECISIONS.md). */
const devExceptions: Record<string, string> = {
  ...exceptions,
  "axe-core": "MPL-2.0",
  "@axe-core/playwright": "MPL-2.0",
  "@csstools/color-helpers": "MIT-0",
  "@csstools/css-syntax-patches-for-csstree": "MIT-0",
};

/** Whether an SPDX expression is allowed: AND binds tighter than OR, and parentheses fail closed. */
export function expressionAllowed(expression: string): boolean {
  const e = expression.trim();
  if (/\bOR\b/i.test(e)) return e.split(/\s+OR\s+/i).some(expressionAllowed);
  if (/\bAND\b/i.test(e)) return e.split(/\s+AND\s+/i).every(expressionAllowed);
  return allowed.has(e);
}

/** Whether a package's license passes: an allowed expression, or its exception's exact string. */
export const allowedFor = (name: string, license: string, recorded: Record<string, string>) =>
  expressionAllowed(license) || recorded[name] === license;

if (import.meta.main) {
  const failures: string[] = [];
  const counts: number[] = [];
  for (const [flag, allowedHere] of [
    ["--prod", exceptions],
    ["", devExceptions],
  ] as const) {
    const raw = execFileSync("pnpm", ["licenses", "list", "--json", ...(flag ? [flag] : [])], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const byLicense = JSON.parse(raw) as Record<string, { name: string; versions: string[] }[]>;
    let count = 0;
    for (const [license, packages] of Object.entries(byLicense)) {
      for (const p of packages) {
        count++;
        if (allowedFor(p.name, license, allowedHere)) continue;
        failures.push(
          `${p.name}@${p.versions.join(",")}: ${license}${flag ? "" : " (development)"}`,
        );
      }
    }
    counts.push(count);
  }
  if (counts.includes(0)) {
    console.error("licenses: pnpm listed no packages");
    process.exit(1);
  }
  if (failures.length) {
    console.error(`Disallowed licenses:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log(
    `licenses: ${counts[0]} production packages and ${counts[1]} in all, every one allowed or recorded`,
  );
}
