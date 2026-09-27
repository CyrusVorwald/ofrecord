import { describe, expect, it } from "vitest";
import { checkElement, valueText } from "./values.ts";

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

  it("groups the thousands of amounts and numbers and nothing else", () => {
    expect(valueText("currency", { amount: "30000.00", currency: "USD" }, context)).toBe(
      "30,000.00 USD",
    );
    expect(valueText("currency", { amount: "-1234567.505", currency: "EUR" }, context)).toBe(
      "-1,234,567.505 EUR",
    );
    expect(valueText("currency", { amount: "9999999999999.99", currency: "USD" }, context)).toBe(
      "9,999,999,999,999.99 USD",
    );
    expect(valueText("number", 12500, context)).toBe("12,500");
    expect(valueText("number", -0.125, context)).toBe("-0.125");
    expect(valueText("rating", 4, context)).toBe("4");
    expect(valueText("text", "10000", context)).toBe("10000");
    expect(valueText("date", "2026-05-03", context)).toBe("2026-05-03");
  });
});

describe("an amount as it is saved", () => {
  const amount = { name: "Amount", type: "currency", config: {} };
  const save = (value: string) => () => checkElement(amount, { amount: value, currency: "USD" });

  it("takes a plain amount of up to 15 digits", () => {
    for (const ok of ["0", "0.50", "-0.5", "250", "9999999999999.99", "-999999999999999"]) {
      expect(save(ok)()).toEqual({ amount: ok, currency: "USD" });
    }
  });

  it("refuses leading zeros and more than 15 digits, naming the field", () => {
    expect(save("007")).toThrow("Amount must be an amount without leading zeros.");
    expect(save("-00.5")).toThrow("Amount must be an amount without leading zeros.");
    expect(save("1234567890123456")).toThrow("Amount must be an amount of at most 15 digits.");
    expect(save(`1${"0".repeat(999_999)}`)).toThrow(
      "Amount must be an amount of at most 15 digits.",
    );
  });
});
