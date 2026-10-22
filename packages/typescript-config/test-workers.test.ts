import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { afterEach, describe, it, mock } from "node:test";
import { testWorkers } from "./test-workers.ts";

describe("testWorkers", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    mock.restoreAll();
  });
  const withCap = (value: string | undefined) => {
    if (value === undefined) delete process.env.OFRECORD_TEST_WORKERS;
    else process.env.OFRECORD_TEST_WORKERS = value;
    return testWorkers();
  };

  it("leaves each runner its own default when unset or empty", () => {
    assert.equal(withCap(undefined), undefined);
    assert.equal(withCap(""), undefined);
  });

  it("reads a positive integer and refuses anything else", () => {
    assert.equal(withCap("1"), 1);
    for (const bad of ["0", "-2", "2.5", "two", " 2"])
      assert.throws(() => withCap(bad), /must be a positive integer/, bad);
  });

  it("lowers a cap above the machine's cores to them, saying so once outside Playwright's workers", () => {
    const warn = mock.method(console, "warn", () => {});
    const cores = availableParallelism();
    assert.equal(withCap(String(cores + 1)), cores);
    assert.equal(warn.mock.callCount(), 1);
    process.env.TEST_WORKER_INDEX = "0";
    assert.equal(withCap(String(cores + 1)), cores);
    assert.equal(warn.mock.callCount(), 1);
  });
});
