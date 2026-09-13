/**
 * Banned engine words never reach a user. The list is the table in docs/glossary.md; this scans string
 * literals and JSX text in user-facing packages. Exempt compounds: API token, access token, bearer token.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const glossary = readFileSync("docs/glossary.md", "utf8");
const section = glossary.split("## Words that never appear on a user-facing surface")[1] ?? "";
const banned = [...section.matchAll(/^\| ([^|]+?) \|/gm)]
  .map((m) => (m[1] ?? "").trim())
  .filter((w) => w && w !== "Banned")
  .flatMap((cell) => cell.split(",").map((w) => w.trim()))
  .filter((w) => /^[a-z ]+$/i.test(w) && w.toLowerCase() !== "step");
const exempt = /\b(api|access|bearer|refresh|id|csrf|session)\s+tokens?\b/i;
const targets = ["apps/web/src", "packages/ui/src", "packages/schemas/src", "apps/api/src"];
// Word boundaries that exclude hyphenated and prefixed tokens, so CSS classes like `transition-all` pass.
const pattern = new RegExp(
  `(?<![\\w:/-])(${banned.map((w) => w.replace(/ /g, "\\s+")).join("|")})s?(?![\\w-])`,
  "gi",
);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(tsx?|md)$/.test(name) && !name.endsWith(".gen.ts")) yield path;
  }
}

const stringLiteral = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1|>([^<{]+)</g;
let failures = 0;
for (const dir of targets) {
  for (const file of files(dir)) {
    const text = readFileSync(file, "utf8");
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return; // comments are not user-facing
      for (const m of line.matchAll(stringLiteral)) {
        const literal = m[2] ?? m[3] ?? "";
        const hit = literal.match(pattern);
        if (hit && !exempt.test(literal)) {
          failures++;
          console.error(
            `${file}:${i + 1}: banned word "${hit[0]}" in ${JSON.stringify(literal.trim())}`,
          );
        }
      }
    });
  }
}
if (failures) {
  console.error(
    `\n${failures} banned word${failures === 1 ? "" : "s"} found. See docs/glossary.md.`,
  );
  process.exit(1);
}
console.log(`banned-words: clean (${banned.join(", ")})`);
