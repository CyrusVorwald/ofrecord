import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { turboCacheDir, turboEnv } from "./step-env.ts";

describe("ci:local's turbo cache variables", () => {
  it("give a gate step the shared cache, and --no-cache turbo's --force", () => {
    assert.deepEqual(turboEnv({ cacheDir: "/shared", here: false, noCache: true }), {
      TURBO_CACHE_DIR: "/shared",
      TURBO_FORCE: "true",
    });
  });

  it("leave TURBO_CACHE_DIR unset under --here, so a working copy never writes the gate's cache", () => {
    assert.deepEqual(turboEnv({ cacheDir: "/shared", here: true, noCache: false }), {});
  });

  it("resolve a relative OFRECORD_TURBO_CACHE where ci:local starts, not in the clone", () => {
    assert.equal(turboCacheDir({}, "/home/u"), "/home/u/.cache/ofrecord/turbo");
    assert.equal(turboCacheDir({ OFRECORD_TURBO_CACHE: "/x" }, "/home/u"), "/x");
    assert.equal(
      turboCacheDir({ OFRECORD_TURBO_CACHE: "rel/turbo" }, "/home/u"),
      `${process.cwd()}/rel/turbo`,
    );
  });
});
