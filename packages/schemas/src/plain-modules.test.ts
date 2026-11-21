import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The modules a browser imports as plain data: each promises to ship no zod, so it imports only
 * other plain modules (a type alone may come from anywhere, since it ships nothing). The comment
 * reader also takes markdown-it, which the web draws Comments with. packages/db imports four of them
 * (lists, context, page-text, uuid) for the lists its columns store, so each of those stays plain too.
 */
const plain: Record<string, readonly string[]> = {
  "channel-words": [],
  "citation-landing": [],
  "comment-markdown": ["markdown-it"],
  "comment-text": [],
  context: [],
  currency: [],
  "email-addresses": [],
  events: [],
  "hold-scope": [],
  http: [],
  identification: [],
  insights: [],
  limits: [],
  lists: [],
  "number-format": [],
  operations: [],
  order: [],
  "operation-text": [],
  "page-text": [],
  "permission-text": [],
  provenance: [],
  query: [],
  "query-check": [],
  "query-match": [],
  slug: [],
  uuid: [],
  "view-keys": [],
  "wall-time": [],
  "working-calendar": [],
};

/**
 * What a module imports at run time: every `import ... from` and `export ... from` but a type's,
 * a bare `import "..."`, and `import()`.
 */
const runtimeImports = (source: string) => [
  ...[...source.matchAll(/^(?:import|export)\s+(?!type\s)[^;]*?from\s+"([^"]+)"/gms)].map(
    (m) => m[1],
  ),
  ...[...source.matchAll(/^import\s+"([^"]+)"/gm)].map((m) => m[1]),
  ...[...source.matchAll(/\bimport\(\s*"([^"]+)"/g)].map((m) => m[1]),
];

describe("the modules a browser reads as plain data", () => {
  it.each(Object.keys(plain))("%s imports only plain modules, so it ships no zod", (name) => {
    const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), "utf8");
    const imports = runtimeImports(source);
    const unplain = imports.filter(
      (path) =>
        !(path?.startsWith("./") && path.slice(2, -3) in plain) &&
        !plain[name]?.includes(path ?? ""),
    );
    expect(unplain).toEqual([]);
  });

  it("holds plain every module packages/db may import, as biome.json allows them", () => {
    type Override = {
      includes: string[];
      linter?: {
        rules?: {
          style?: { noRestrictedImports?: { options: { patterns: { group: string[] }[] } } };
        };
      };
    };
    const { overrides } = JSON.parse(
      readFileSync(new URL("../../../biome.json", import.meta.url), "utf8"),
    ) as { overrides: Override[] };
    const allowed = overrides
      .filter((o) => o.includes.some((path) => path.startsWith("packages/db/")))
      .flatMap((o) => o.linter?.rules?.style?.noRestrictedImports?.options.patterns ?? [])
      .flatMap((p) => p.group)
      .flatMap((path) => /^!@ofrecord\/schemas\/(.+)$/.exec(path)?.[1] ?? []);
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.filter((name) => !(name in plain))).toEqual([]);
  });

  it("finds a run-time import, and lets a type alone through", () => {
    expect(
      runtimeImports(
        'import { z } from "zod";\nimport type { X } from "./x.ts";\nimport {\n  a,\n} from "./lists.ts";\nexport * from "./contracts/index.ts";\nexport type { Y } from "./y.ts";\n',
      ),
    ).toEqual(["zod", "./lists.ts", "./contracts/index.ts"]);
  });
});
