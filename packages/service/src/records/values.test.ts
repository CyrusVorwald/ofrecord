import { describe, expect, it } from "vitest";
import { valueText } from "./values.ts";

describe("a value as a person reads it", () => {
  const context = {
    options: [
      { id: "net30", label: "Net 30" },
      { id: "net60", label: "Net 60" },
    ],
    actorName: (id: string) => (id === "a1" ? "Ada Approver" : "Someone"),
  };

  it("reads each type the same wherever it is shown", () => {
    expect(valueText("currency", { amount: "250.00", currency: "USD" }, context)).toBe(
      "250.00 USD",
    );
    expect(valueText("checkbox", false, context)).toBe("No");
    expect(valueText("select", { option_id: "net30" }, context)).toBe("Net 30");
    // A form answer holds the option's id bare.
    expect(valueText("select", "net60", context)).toBe("Net 60");
    expect(valueText("multi_select", ["net30", "net60"], context)).toBe("Net 30, Net 60");
    expect(valueText("actor_reference", { actor_id: "a1" }, context)).toBe("Ada Approver");
    expect(valueText("record_reference", { record_id: "r1" }, context)).toBe("Another record");
    expect(
      valueText("location", { line1: "1 Main St", city: "Springfield", zip: "" }, context),
    ).toBe("1 Main St, Springfield");
    expect(valueText("phone", { e164: "+15550100" }, context)).toBe("+15550100");
    expect(valueText("number", 3, context)).toBe("3");
    expect(valueText("text", null, context)).toBe("");
  });
});
