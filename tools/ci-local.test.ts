import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

// What ci:local plans is tested on the pure planner (tools/lib/workflow.test.ts); this only proves
// the script reads the repository's workflow and prints a plan, with no checkout made.
describe("ci:local --list", () => {
  it("prints the plan and exits 0", () => {
    const result = spawnSync("node", ["tools/ci-local.ts", "--list"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^checks\.1 /m);
  });
});
