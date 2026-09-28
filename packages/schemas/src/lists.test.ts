import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the closed lists a browser reads", () => {
  it("import no zod, so a client that reads them ships none", () => {
    const source = readFileSync(new URL("./lists.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/\bimport\b/);
  });
});
