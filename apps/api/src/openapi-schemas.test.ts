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
