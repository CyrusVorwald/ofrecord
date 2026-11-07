import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runs, SHARDS } from "./web-test.ts";

describe("the web package's test runs", () => {
  it("runs the unit tests, each story shard, the motion and PDF stories, each touch shard, and the touch stories at full motion, apart", () => {
    const projects = runs([]).map((r) => [r[2], r.find((a) => a.startsWith("--shard"))]);
    assert.deepEqual(projects, [
      ["web", undefined],
      ...Array.from({ length: SHARDS }, (_, i) => ["stories", `--shard=${i + 1}/${SHARDS}`]),
      ["motion stories", undefined],
      ["pdf stories", undefined],
      ...Array.from({ length: SHARDS }, (_, i) => ["stories touch", `--shard=${i + 1}/${SHARDS}`]),
      ["motion stories touch", undefined],
    ]);
  });

  it("passes the arguments given to every run, where a run left empty passes", () => {
    for (const run of runs(["src/a.stories.tsx", "--maxWorkers=2"])) {
      assert.deepEqual(run.slice(-2), ["src/a.stories.tsx", "--maxWorkers=2"]);
      assert.ok(run.includes("--passWithNoTests"));
    }
  });

  it("fails a project that finds no test when no argument narrows it", () => {
    for (const run of runs([])) assert.ok(!run.includes("--passWithNoTests"));
  });
});
