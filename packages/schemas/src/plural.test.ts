import { describe, expect, it } from "vitest";
import { pluralOf } from "./plural.ts";

describe("pluralOf", () => {
  it("makes the last word plural by the common rules", () => {
    expect(pluralOf("Equipment loan")).toBe("Equipment loans");
    expect(pluralOf("Purchase request ")).toBe("Purchase requests");
    expect(pluralOf("Single audit follow-up")).toBe("Single audit follow-ups");
    expect(pluralOf("Business")).toBe("Businesses");
    expect(pluralOf("Policy")).toBe("Policies");
    expect(pluralOf("Day")).toBe("Days");
    expect(pluralOf("Batch")).toBe("Batches");
    expect(pluralOf("Form 2")).toBe("Form 2");
  });
});
