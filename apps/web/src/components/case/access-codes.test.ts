import { describe, expect, it } from "vitest";
import { generatedCode } from "./access-codes";

describe("generatedCode", () => {
  it("draws eight characters from an alphabet with no look-alikes", () => {
    const code = generatedCode((n) => Uint32Array.from({ length: n }, (_, i) => i * 7));
    expect(code).toHaveLength(8);
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]+$/);
    expect(generatedCode()).not.toMatch(/[01ILO]/);
  });
});
