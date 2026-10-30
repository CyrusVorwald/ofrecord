import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The service reads a request through its operation's contract, which the registry parses; every
 * other parse of a definition here is of stored data. A request's maxima must never refuse that
 * read (runtime R5-1), so it parses with the stored schemas (`StoredProcessDefinition`,
 * `StoredRequirement`), which take no maximum.
 */
const capped =
  /\b(ProcessDefinition|ProcessDefinitionSchema|Requirement|CaseViewDefinition)\.(safeParse|parse)\(/;

const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.ts$/.test(name) && !/\.test\.ts$/.test(name) && !name.includes("testing/"))
    .map((name) => join(dir, name));

describe("stored reads", () => {
  it("finds a capped schema parsing stored data", () => {
    expect(capped.test("const d = ProcessDefinition.parse(v.definition);")).toBe(true);
    expect(capped.test("const d = StoredProcessDefinition.parse(v.definition);")).toBe(false);
  });

  it("parses no stored definition with a request's maxima", () => {
    const found = sources(import.meta.dirname).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (capped.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
