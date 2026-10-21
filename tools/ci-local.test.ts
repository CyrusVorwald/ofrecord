import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

/** `ci:local --list`: the plan alone, with no checkout made and nothing run. */
function list(...flags: string[]): string {
  const result = spawnSync("node", ["tools/ci-local.ts", "--list", ...flags], {
    encoding: "utf8",
    env: { ...process.env, OFRECORD_TURBO_CACHE: "/cache-for-the-test" },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

describe("ci:local's turbo cache", () => {
  it("is the folder OFRECORD_TURBO_CACHE names, and CI's cache action is turbo's own here", () => {
    const out = list();
    assert.match(out, /^Turbo's cache: \/cache-for-the-test\.$/m);
    assert.match(out, /skip \(turbo reads and writes the shared cache folder itself/);
  });

  it("--here leaves the gate's shared cache alone", () => {
    assert.match(list("--here"), /^Turbo's cache: turbo's default \(--here never writes/m);
  });

  it("--no-cache runs every task cold", () => {
    assert.match(list("--no-cache"), /not read \(--no-cache\), so every task runs/);
  });
});
