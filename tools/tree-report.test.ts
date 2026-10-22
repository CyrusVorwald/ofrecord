import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { changes } from "./tree-report.ts";

describe("tree-report", () => {
  it("fails a package swapped for another, the count unchanged, and passes the same names", () => {
    const before = { "@ofrecord/api": ["hono", "pg", "zod"] };
    assert.deepEqual(changes(before, { "@ofrecord/api": ["hono", "pg", "zod"] }), {
      "@ofrecord/api": { added: [], removed: [] },
    });
    assert.deepEqual(changes(before, { "@ofrecord/api": ["hono", "postgres", "zod"] }), {
      "@ofrecord/api": { added: ["postgres"], removed: ["pg"] },
    });
  });

  it("lists every package of an app the baseline does not have yet", () => {
    assert.deepEqual(changes({}, { "@ofrecord/web": ["react"] }), {
      "@ofrecord/web": { added: ["react"], removed: [] },
    });
  });
});
