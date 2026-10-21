import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

/** `ci:local --list`: the plan alone, with no checkout made and nothing run. */
function plan(...flags: string[]): Map<string, string> {
  const result = spawnSync("node", ["tools/ci-local.ts", "--list", ...flags], {
    encoding: "utf8",
    env: { ...process.env, OFRECORD_CI_CACHE: "/cache-for-the-test" },
  });
  assert.equal(result.status, 0, result.stderr);
  return new Map(
    result.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, 11).trim(), line.slice(12)] as const),
  );
}

describe("ci:local's turbo cache, as CI's actions/cache", () => {
  it("restores at the cache step and saves as the checks job's last step", () => {
    const steps = plan();
    assert.match(steps.get("checks.4") ?? "", /^run .*restore \.turbo from \/cache-for-the-test/);
    assert.match(steps.get("checks.save") ?? "", /^run .*save \.turbo to \/cache-for-the-test/);
    const ids = [...steps.keys()];
    assert.equal(ids.indexOf("checks.save") + 1, ids.indexOf("e2e.0"), "the save ends the job");
  });

  it("--no-cache neither restores nor saves, so every task runs cold", () => {
    const steps = plan("--no-cache");
    assert.match(steps.get("checks.4") ?? "", /^skip \(--no-cache\)/);
    assert.match(steps.get("checks.save") ?? "", /^skip \(--no-cache\)/);
  });

  it("--here keeps the worktree's own .turbo out of the shared cache", () => {
    const steps = plan("--here");
    assert.match(steps.get("checks.4") ?? "", /^skip \(--here/);
    assert.match(steps.get("checks.save") ?? "", /^skip \(--here/);
  });

  it("--from restores the cache first, as a fresh checkout has none", () => {
    const steps = plan("--from", "turbo run");
    assert.match(steps.get("checks.3") ?? "", /^run /);
    assert.match(steps.get("checks.4") ?? "", /^run .*restore/);
    assert.match(steps.get("checks.5") ?? "", /^skip \(before --from/);
  });
});
