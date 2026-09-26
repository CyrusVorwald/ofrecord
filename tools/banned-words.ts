/**
 * Banned engine words never reach a user. The list is the table in docs/glossary.md. This parses each
 * source file with the TypeScript compiler and checks every string literal, template literal, JSX text,
 * and JSX attribute in the packages that produce user-facing text. Exempt compounds (API token, access
 * token, bearer token) are removed before matching. CSS class tokens such as `transition-all` do not
 * match because the word must stand alone.
 */
import { readFileSync } from "node:fs";
import { bannedPattern, bannedWords, stripExempt } from "@ofrecord/glossary";
import ts from "typescript";
import { files } from "./lib/files.ts";

const banned = bannedWords();
const pattern = bannedPattern(banned, "gi");
const targets = [
  "apps/web/src",
  "apps/api/src",
  "packages/ui/src",
  "packages/schemas/src",
  "packages/service/src",
  "packages/engine/src",
  "packages/ports/src",
  "packages/adapters/chromium/src",
  "packages/adapters/local/src",
  "packages/adapters/oidc/src",
];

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
  for (const file of files(dir, { match: /\.tsx?$/ })) {
    if (file.endsWith(".gen.ts") || /\.test\.tsx?$/.test(file)) continue;
    const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      kind,
    );
    for (const { text, pos } of userFacingText(source)) {
      const hit = stripExempt(text).match(pattern);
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
