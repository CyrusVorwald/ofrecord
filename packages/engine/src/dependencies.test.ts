import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("engine package", () => {
  it("depends only on zod and @ofrecord/schemas", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(["@ofrecord/schemas", "zod"]);
  });
});
