/**
 * No user-facing string, API field, or generated document uses a word the glossary bans
 * (docs/glossary.md, "Words that never appear on a user-facing surface"; acceptance criterion 13).
 * Every sentence the product shows begins as a string literal, template literal, or JSX text in
 * these packages, and every API field and schema name as a property name or literal in
 * `packages/schemas`, so scanning them covers the UI, the API and its OpenAPI document, the notices
 * and emailed pages, and the Audit package; only the data people enter is not in the source.
 *
 * A word matches standing alone, in either number, or joined by hyphens to other words
 * (`multi-step`, `step-by-step`), and inside an identifier split at its underscores and capitals
 * (`next_step`, `stepCount`). Joined by a hyphen to a digit it is a class name (`step-2`), and after
 * a colon or a slash a class variant or a path, so neither matches; nor does a longer word that
 * contains it (`stepwise`, `footstep`). `pnpm lint-selftest` proves each case on fixtures.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { files } from "./lib/files.ts";

/** The glossary's banned table, which is this one word. */
const banned = ["step"];
const pattern = new RegExp(
  `(?<![\\w:/])(?<!(?:^|[^a-z])-)(${banned.join("|")})s?(?!\\w)(?!-(?![a-z]))`,
  "gi",
);
/** An identifier's words: `next_step` and `nextStep` read as "next step". */
const words = (text: string): string =>
  text.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2");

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

function* userFacingText(
  source: ts.SourceFile,
  propertyNames: boolean,
): Generator<{ text: string; pos: number }> {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const visit = function* (node: ts.Node): Generator<{ text: string; pos: number }> {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      yield { text: node.text, pos: node.getStart(source) };
    } else if (ts.isTemplateExpression(node)) {
      yield { text: node.head.text, pos: node.getStart(source) };
      for (const span of node.templateSpans)
        yield { text: span.literal.text, pos: span.literal.getStart(source) };
    } else if (ts.isJsxText(node)) {
      yield { text: node.text, pos: node.getStart(source) };
    } else if (
      propertyNames &&
      (ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node) ||
        ts.isPropertySignature(node)) &&
      ts.isIdentifier(node.name)
    ) {
      yield { text: node.name.text, pos: node.name.getStart(source) };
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
    for (const { text, pos } of userFacingText(source, dir === "packages/schemas/src")) {
      const hit = words(text).match(pattern);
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
