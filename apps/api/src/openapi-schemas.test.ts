import { describe, expect, it } from "vitest";
import { z } from "zod";
import { schemaComponents } from "./openapi-schemas.ts";

describe("the document's object rules", () => {
  // An exactOptional field may be left out though it refuses undefined (schemas B-9: a page's tree).
  it("requires no field that may be left out, an exact optional one included", () => {
    const shape = z.strictObject({
      kept: z.string(),
      loose: z.string().optional(),
      exact: z.string().exactOptional(),
    });
    for (const io of ["input", "output"] as const)
      expect(schemaComponents()[io](shape), io).toMatchObject({ required: ["kept"] });
  });
});

describe("a record over an enum's keys", () => {
  // A record answers every key, a partial record any (schemas D-3: the notice modes).
  it("is an object whose keys are required as zod requires them", () => {
    const kinds = z.enum(["a", "b"]);
    const io = schemaComponents();
    expect(io.output(z.record(kinds, z.string()))).toMatchObject({ required: ["a", "b"] });
    expect(io.input(z.partialRecord(kinds, z.string()))).not.toHaveProperty("required");
    expect(io.input(z.partialRecord(kinds, z.string()))).toMatchObject({
      additionalProperties: false,
    });
    expect(io.input(z.record(kinds, z.string()))).not.toHaveProperty("additionalProperties");
  });
});
