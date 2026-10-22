import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { allowedFor, exceptions } from "./licenses.ts";

describe("licenses", () => {
  it("evaluates an SPDX expression, AND before OR, and fails a parenthesised one closed", () => {
    for (const [expression, allowed] of [
      ["MIT", true],
      ["GPL-3.0", false],
      ["MIT OR GPL-3.0", true],
      ["MIT AND GPL-3.0", false],
      ["GPL-3.0 OR MIT AND Apache-2.0", true],
      ["MIT AND GPL-3.0 OR GPL-2.0", false],
      ["(MIT OR Apache-2.0)", false],
    ] as const)
      assert.equal(allowedFor("some-package", expression, {}), allowed, expression);
  });

  it("passes an exception only for its package and its exact license string", () => {
    assert.equal(exceptions.lightningcss, "MPL-2.0");
    assert.equal(allowedFor("lightningcss", "MPL-2.0", exceptions), true);
    assert.equal(allowedFor("lightningcss", "MPL-2.0 OR GPL-3.0", exceptions), false);
    assert.equal(allowedFor("another-package", "MPL-2.0", exceptions), false);
  });
});
