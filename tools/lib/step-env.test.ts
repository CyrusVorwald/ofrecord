import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stepEnv, turboCacheDir, turboEnv } from "./step-env.ts";

describe("ci:local's step environment", () => {
  it("gives a gate step the shared cache, and --no-cache turbo's --force", () => {
    const env = stepEnv(
      { PATH: "/bin" },
      turboEnv({ cacheDir: "/shared", here: false, noCache: true }),
      { CI: "true" },
    );
    assert.equal(env.TURBO_CACHE_DIR, "/shared");
    assert.equal(env.TURBO_FORCE, "true");
    assert.equal(env.PATH, "/bin");
  });

  it("leaves TURBO_CACHE_DIR unset under --here, so a working copy never writes the gate's cache", () => {
    const env = stepEnv({}, turboEnv({ cacheDir: "/shared", here: true, noCache: false }), {});
    assert.equal("TURBO_CACHE_DIR" in env, false);
    assert.equal("TURBO_FORCE" in env, false);
  });

  it("lets the workflow's own env win over what the run adds", () => {
    const env = stepEnv(turboEnv({ cacheDir: "/shared", here: false, noCache: false }), {
      TURBO_CACHE_DIR: "/workflow",
    });
    assert.equal(env.TURBO_CACHE_DIR, "/workflow");
  });

  it("resolves a relative OFRECORD_TURBO_CACHE where ci:local starts, not in the clone", () => {
    assert.equal(turboCacheDir({}, "/home/u"), "/home/u/.cache/ofrecord/turbo");
    assert.equal(turboCacheDir({ OFRECORD_TURBO_CACHE: "/x" }, "/home/u"), "/x");
    assert.equal(
      turboCacheDir({ OFRECORD_TURBO_CACHE: "rel/turbo" }, "/home/u"),
      `${process.cwd()}/rel/turbo`,
    );
  });
});
