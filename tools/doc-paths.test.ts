import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { docPathProblems, unresolved } from "./doc-paths.ts";

const tracked = [
  "apps/web/src/lib/brief.ts",
  "apps/web/src/lib/api.ts",
  "packages/ui/src/lib/api.ts",
  "apps/web/src/routes/_app.exports.$exportId.tsx",
  "docs/client-architecture.md",
  "docs/client/lists.md",
  "DECISIONS.md",
];

describe("unresolved", () => {
  it("accepts a path a tracked file is or ends with, and a link that resolves from its file", () => {
    const text = [
      "Read in `src/lib/brief.ts` and `routes/_app.exports.$exportId.tsx`;",
      "see [the rules](../client-architecture.md) and [the decisions](../../DECISIONS.md#x).",
    ].join("\n");
    assert.deepEqual(unresolved("docs/client/inbox.md", text, tracked), []);
  });

  it("names a path no tracked file holds, with its line", () => {
    const text = "Intro.\nRecorded in `wave-7-audit/decisions-for-owner.md`.";
    assert.deepEqual(unresolved("docs/client/settings.md", text, tracked), [
      { line: 2, path: "wave-7-audit/decisions-for-owner.md" },
    ]);
  });

  it("names a link that does not resolve from its own file", () => {
    assert.deepEqual(unresolved("docs/client/inbox.md", "[x](client-architecture.md)", tracked), [
      { line: 1, path: "client-architecture.md" },
    ]);
  });

  it("counts a bare file name only when exactly one tracked file has it", () => {
    assert.deepEqual(unresolved("docs/x.md", "`brief.ts`", tracked), []);
    assert.deepEqual(unresolved("docs/x.md", "`api.ts`", tracked), [{ line: 1, path: "api.ts" }]);
  });

  it("leaves addresses, URLs, schemes, patterns, and a bare name in prose alone", () => {
    const text =
      "`/chat/connect/{token}`, `/settings`, https://example.org/a.md, `docs/client/*.md`, `src/**/*.tsx`, `@[Ada](actor:<id>)`, as pdf.js does";
    assert.deepEqual(unresolved("docs/x.md", text, tracked), []);
  });
});

describe("the client docs", () => {
  it("name only file paths that exist", () => {
    assert.deepEqual(docPathProblems(), []);
  });
});
