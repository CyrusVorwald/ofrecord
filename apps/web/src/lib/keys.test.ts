// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { partialMatchKey } from "@tanstack/react-query";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { keys } from "./keys";
import { attributeList, commentList } from "./tables";

/**
 * Query keys are spelled in keys.ts alone (docs/client-architecture.md), so a key the cache holds
 * is always one keys.ts can build and an invalidation always reaches it. Anywhere else in src, an
 * array written where a query key goes fails here.
 */
const src = join(import.meta.dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|stories)\.tsx?$|\.gen\.ts$/.test(entry.name)
      ? [path]
      : [];
  });

/** Methods of the query client whose first argument is a key. */
const keyed = new Set(["getQueryData", "setQueryData", "getQueryState", "removeQueries"]);

function literalKeys(path: string, text = readFileSync(path, "utf8")): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const at = () =>
      `${relative(src, path)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(source) === "queryKey" &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      found.push(at());
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      keyed.has(node.expression.name.text) &&
      node.arguments[0] !== undefined &&
      ts.isArrayLiteralExpression(node.arguments[0])
    ) {
      found.push(at());
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("query keys", () => {
  it("are written in keys.ts and nowhere else", () => {
    const scanned = files(src).filter((path) => !path.endsWith(join("lib", "keys.ts")));
    expect(scanned.length).toBeGreaterThan(10);
    expect(scanned.flatMap((path) => literalKeys(path))).toEqual([]);
  });

  it("nest a case's comments under the case, so its every event reads them again", () => {
    expect(commentList({ case_id: "c1" }).queryKey.slice(0, 2)).toEqual([...keys.case("c1")]);
  });

  it("reach every list of attributes, the applicability picker's among them, from one write", () => {
    for (const owner of [
      { object_id: "o1" },
      { process_id: "p1" },
      { object_id: "o1", process_id: "p1" },
    ])
      expect(partialMatchKey(attributeList(owner).queryKey, keys.lists("attributes"))).toBe(true);
  });

  it("would be caught written anywhere else", () => {
    const probe = `useQuery({ queryKey: ["case", id] });\nqueryClient.setQueryData(["session"], s);`;
    expect(literalKeys(join(src, "probe.ts"), probe)).toEqual(["probe.ts:1", "probe.ts:2"]);
  });
});
