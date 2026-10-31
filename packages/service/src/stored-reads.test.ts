import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A request is read through its operation's contract, which the registry parses; every other parse
 * of a definition in the service, the engine, or the API is of stored data. A request's maxima must
 * never refuse that read (runtime R5-1), so it parses with the stored schemas
 * (`StoredProcessDefinition`, `StoredRequirement`), which take no maximum.
 */
const cappedSchemas = ["ProcessDefinition", "Requirement", "CaseViewDefinition"];

/** The names a file's code calls a capped schema by: its own, and any it imports it as. */
const localNames = (source: string) => {
  const names = new Set(cappedSchemas);
  for (const [, inner] of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"@ofrecord\/schemas[^"]*"/g,
  ))
    for (const [, name, alias] of (inner ?? "").matchAll(/(?:type\s+)?(\w+)\s+as\s+(\w+)/g))
      if (cappedSchemas.includes(name ?? "") && alias) names.add(alias);
  return names;
};

/** Each line that parses with a capped schema, by any name the file gives it. */
const cappedParses = (source: string) => {
  const names = [...localNames(source)].join("|");
  const parse = new RegExp(`(?<![\\w.])(${names})\\.(safeParse|parse)\\(`);
  return source
    .split("\n")
    .flatMap((line, i) => (parse.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
};

const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.ts$/.test(name) && !/\.test\.ts$/.test(name) && !name.includes("testing/"))
    .map((name) => join(dir, name));

const roots = ["../../service/src", "../../engine/src", "../../../apps/api/src"].map((root) =>
  join(import.meta.dirname, root),
);

describe("stored reads", () => {
  it("finds a capped schema parsing stored data, by its own name or an alias", () => {
    expect(cappedParses("const d = ProcessDefinition.parse(v.definition);")).toHaveLength(1);
    expect(
      cappedParses(
        'import { ProcessDefinition as Def } from "@ofrecord/schemas";\nconst d = Def.safeParse(v);',
      ),
    ).toHaveLength(1);
    expect(cappedParses("const d = StoredProcessDefinition.parse(v.definition);")).toEqual([]);
  });

  it("parses no stored definition with a request's maxima", () => {
    const found = roots.flatMap((root) =>
      sources(root).flatMap((file) =>
        cappedParses(readFileSync(file, "utf8")).map((line) => `${file}:${line}`),
      ),
    );
    expect(found).toEqual([]);
  });
});
