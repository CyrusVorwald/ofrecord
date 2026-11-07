import { describe, expect, it } from "vitest";
import { contracts } from "./contracts/index.ts";
import { operations } from "./operations.ts";
import { operationOf } from "./operations-write.ts";

// The table is data held equal to what the contracts imply, so a layout or a doc comment edit is
// no failure (operations-write.ts writes it again).
describe("the operation table", () => {
  it("is the contracts' method, path, path fields, permissions, confirmation, tier, versioning, and sensitivity", () => {
    expect(operations).toEqual(Object.fromEntries(contracts.map((c) => [c.name, operationOf(c)])));
    expect(Object.keys(operations)).toEqual(contracts.map((c) => c.name));
  });
});
