/**
 * Banned engine words never reach a user. The list is the table in docs/glossary.md. This parses each
 * source file with the TypeScript compiler and checks every string literal, template literal, JSX text,
 * and JSX attribute in the packages that produce user-facing text. Exempt compounds (API token, access
 * token, bearer token) are removed before matching. CSS class tokens such as `transition-all` do not
 * match because the word must stand alone.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const glossary = readFileSync("docs/glossary.md", "utf8");
const section = glossary.split("## Words that never appear on a user-facing surface")[1] ?? "";
const banned = [...section.matchAll(/^\| ([^|]+?) \|/gm)]
  .map((m) => (m[1] ?? "").trim())
  .filter((cell) => cell && cell !== "Banned")
  .flatMap((cell) => cell.split(",").map((w) => w.trim()))
  .filter((w) => /^[a-z][a-z -]*$/i.test(w));
if (banned.length < 5)
  throw new Error(`banned-words: glossary table not found or too short (${banned.length} words)`);

const exempt = /\b(api|access|bearer|refresh|id|csrf|session)\s+tokens?\b/gi;
const pattern = new RegExp(
  `(?<![\\w:/-])(${banned.map((w) => w.replace(/[-\s]+/g, "[\\\\s-]+")).join("|")})s?(?![\\w-])`,
  "gi",
);
const targets = [
  "apps/web/src",
  "apps/api/src",
  "packages/ui/src",
  "packages/schemas/src",
  "packages/service/src",
  "packages/engine/src",
  "packages/ports/src",
  "packages/adapters/local/src",
  "packages/adapters/oidc/src",
];

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".gen.ts") && !/\.test\.tsx?$/.test(name))
      yield path;
  }
}

function* userFacingText(source: ts.SourceFile): Generator<{ text: string; pos: number }> {
  const visit = function* (node: ts.Node): Generator<{ text: string; pos: number }> {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      yield { text: node.text, pos: node.getStart(source) };
    } else if (ts.isTemplateExpression(node)) {
      yield { text: node.head.text, pos: node.getStart(source) };
      for (const span of node.templateSpans)
        yield { text: span.literal.text, pos: span.literal.getStart(source) };
    } else if (ts.isJsxText(node)) {
      yield { text: node.text, pos: node.getStart(source) };
    }
    for (const child of node.getChildren(source)) yield* visit(child);
  };
  yield* visit(source);
}

let failures = 0;
for (const dir of targets) {
  for (const file of files(dir)) {
    const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      kind,
    );
    for (const { text, pos } of userFacingText(source)) {
      const hit = text.replace(exempt, " ").match(pattern);
      if (hit) {
        failures++;
        const { line } = source.getLineAndCharacterOfPosition(pos);
        console.error(
          `${file}:${line + 1}: banned word "${hit[0]}" in ${JSON.stringify(text.trim().slice(0, 80))}`,
        );
      }
    }
  }
}
if (failures) {
  console.error(
    `\n${failures} banned word${failures === 1 ? "" : "s"} found. See docs/glossary.md.`,
  );
  process.exit(1);
}
console.log(`banned-words: clean (${banned.join(", ")})`);
