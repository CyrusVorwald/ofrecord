import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rowId } from "./inputs.ts";
import { isRowId } from "./uuid.ts";

describe("isRowId", () => {
  it("reads a UUID as rowId does, in either case", async () => {
    await fc.assert(
      fc.property(fc.uuid(), fc.boolean(), (id, upper) => {
        const text = upper ? id.toUpperCase() : id;
        expect(isRowId(text)).toBe(rowId.safeParse(text).success);
      }),
    );
  });

  // RFC 9562's Nil and Max UUIDs, which fc.uuid() never makes.
  it.each([
    "00000000-0000-0000-0000-000000000000",
    "ffffffff-ffff-ffff-ffff-ffffffffffff",
    "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
    "00000000-0000-0000-0000-00000000000",
  ])("reads %s as rowId does", (text) => {
    expect(isRowId(text)).toBe(rowId.safeParse(text).success);
  });

  it("refuses text around a UUID, and one with no version or variant", () => {
    const id = "0192f0a0-0000-7000-8000-000000000001";
    expect(isRowId(id)).toBe(true);
    for (const text of [
      `x${id}`,
      `${id}x`,
      ` ${id}`,
      id.replace("-7", "-0"),
      id.replace("-8", "-c"),
    ])
      expect(isRowId(text), text).toBe(false);
  });
});
