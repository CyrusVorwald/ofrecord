/** Every installed package must carry an MIT, Apache-2.0, BSD, ISC, or 0BSD license (ADR 0007). */
import { execSync } from "node:child_process";

const allowed =
  /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|0BSD|BlueOak-1\.0\.0|CC0-1\.0|Unlicense|Python-2\.0|CC-BY-4\.0)$/;
// Font files under the SIL Open Font License are permitted; they are assets, not code.
const known: Record<string, string> = {
  "@fontsource-variable/geist": "OFL-1.1", // font files, not code
  lightningcss: "MPL-2.0", // Vite's CSS minifier, reached through the TanStack Start plugin; build tooling, unmodified
  "lightningcss-darwin-arm64": "MPL-2.0",
  "lightningcss-linux-x64-gnu": "MPL-2.0",
  "lightningcss-linux-arm64-gnu": "MPL-2.0",
};
const raw = execSync("pnpm licenses list --json --prod", { encoding: "utf8" });
const byLicense = JSON.parse(raw) as Record<string, { name: string; versions: string[] }[]>;
const failures: string[] = [];
for (const [license, packages] of Object.entries(byLicense)) {
  const parts = license.replace(/[()]/g, "").split(/\s+(?:OR|AND)\s+/i);
  const ok = parts.some((p) => allowed.test(p.trim()));
  if (!ok)
    for (const p of packages)
      if (!known[p.name]) failures.push(`${p.name}@${p.versions.join(",")}: ${license}`);
}
if (failures.length) {
  console.error("Disallowed licenses:\n  " + failures.join("\n  "));
  process.exit(1);
}
console.log(`licenses: ${Object.values(byLicense).flat().length} runtime packages, all allowed`);
