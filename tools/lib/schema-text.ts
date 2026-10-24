/**
 * The text the contracts document themselves with, which the browser never downloads (owner,
 * 24 October; docs/client-architecture.md, Checking a form): an operation's `description` in its
 * `contract({...})` call and a schema's in `.meta({ description })` and `.describe(...)`. The web
 * build removes it from `packages/schemas/src` as it bundles the contracts the browser checks forms
 * by (`schemaText`), so one source serves the server's OpenAPI and the browser's checks, and
 * `tools/check-client.ts` fails a build that ships any of it (`documentation`).
 */
import ts from "typescript";

/** A file of `packages/schemas/src`, but a test, by its path. */
const schemaSource = /\/packages\/schemas\/src\/(?!.*\.test\.ts$).*\.ts$/;

/** A literal text, or literals joined with `+`. */
function isText(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return isText(node.left) && isText(node.right);
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node)
  );
}

/** A call that documents: `.meta(...)`, or a contract's, whose object names its `kind`. */
function documents(call: ts.CallExpression, object: ts.ObjectLiteralExpression): boolean {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "meta") return true;
  const name = ts.isIdentifier(callee) ? callee.text : "";
  return (
    /[cC]ontract$/.test(name) ||
    object.properties.some((p) => p.name && ts.isIdentifier(p.name) && p.name.text === "kind")
  );
}

/** A span of documentation: where it is in the source, and the literal text it holds. */
interface Span {
  start: number;
  end: number;
  text: string;
}

/** `.describe("…")` whole, from its dot to the end of the call. */
function describeSpan(call: ts.CallExpression): Span | null {
  const callee = call.expression;
  const [first] = call.arguments;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "describe") return null;
  if (!first || !isText(first)) return null;
  return { start: callee.name.getStart() - 1, end: call.end, text: first.getText() };
}

/** A documenting call's `description: "…"` properties, each with the comma after it. */
function descriptionSpans(call: ts.CallExpression, code: string): Span[] {
  const [first] = call.arguments;
  if (!first || !ts.isObjectLiteralExpression(first) || !documents(call, first)) return [];
  return first.properties.flatMap((p) => {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) return [];
    if (p.name.text !== "description" || !isText(p.initializer)) return [];
    const after = /^\s*,[ \t]*/.exec(code.slice(p.end));
    return [
      { start: p.getStart(), end: p.end + (after?.[0].length ?? 0), text: p.initializer.getText() },
    ];
  });
}

/** Each place documentation is written in `code`. */
function spans(code: string): Span[] {
  const source = ts.createSourceFile("schema.ts", code, ts.ScriptTarget.Latest, true);
  const found: Span[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const described = describeSpan(node);
      found.push(...(described ? [described] : descriptionSpans(node, code)));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `code` with its documentation removed. */
export function withoutDocumentation(code: string): string {
  let out = code;
  for (const { start, end } of spans(code).sort((a, b) => b.start - a.start))
    out = out.slice(0, start) + out.slice(end);
  return out;
}

/** The documentation `code` holds, each text as its literal reads, quotes removed. */
export const documentation = (code: string): string[] =>
  spans(code).map(({ text }) => text.slice(1, -1));

/** The web build's step that bundles `packages/schemas/src` without its documentation. */
export function schemaText() {
  return {
    name: "ofrecord:schema-text",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (!schemaSource.test(id.split("?")[0] ?? "") || !/description|describe/.test(code))
        return null;
      const stripped = withoutDocumentation(code);
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}
