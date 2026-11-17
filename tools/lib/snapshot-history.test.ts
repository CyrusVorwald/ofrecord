/** A snapshot's rewrites are appended to its history, so no earlier reason or absorbed break is lost. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rewritten } from "./snapshot-history.ts";

describe("snapshot history", () => {
  const first = {
    reason: "PR 1",
    date: "2026-11-08",
    allowed_breaking: { reason: "PR 1", changes: ["response-property-removed"] },
    commit: "aaaaaaa",
  };
  const second = { reason: "PR 2", date: "2026-11-09", commit: "bbbbbbb" };

  it("puts the latest rewrite on top and appends it to the history", () => {
    const once = rewritten(undefined, first);
    assert.deepEqual(once, {
      reason: "PR 1",
      date: "2026-11-08",
      allowed_breaking: { reason: "PR 1", changes: ["response-property-removed"] },
      history: [first],
    });
    const twice = rewritten(once, second);
    assert.deepEqual(twice, { reason: "PR 2", date: "2026-11-09", history: [first, second] });
  });

  it("starts the history from a note written before it was kept", () => {
    assert.deepEqual(rewritten({ reason: "old", date: "2026-10-11" }, second).history, [second]);
  });
});
