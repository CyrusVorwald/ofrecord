import type { Applicability, ProcessDefinition, RuleTable } from "@ofrecord/schemas";
import { purchaseRequest, withRequirement } from "./purchase-request.ts";

/**
 * A rule table on the purchase request (docs/process-definition.md, Rule tables): Legal review
 * applies when Vendor risk is high. Rules 1 and 2 overlap at 100,000 or more for a new vendor, so
 * `first` gives rule 1 there and `unique` gives no result.
 */
export const vendorRisk: RuleTable = {
  id: "risk",
  name: "Vendor risk",
  inputs: [{ attribute: "amount" }, { attribute: "vendor" }],
  output: { name: "Risk", otherwise: "standard" },
  hit: "first",
  rules: [
    {
      when: [[{ op: ">=", value: 100000 }], "-"],
      result: "high",
      reason: "Purchases of 100,000 or more need legal review.",
    },
    {
      when: [[{ op: ">=", value: 25000 }], ["new"]],
      result: "high",
      reason: "New vendors at 25,000 or more need legal review.",
    },
    { when: ["-", ["known"]], result: "low" },
  ],
};

/** Legal review applying when `appliesWhen` holds, with Vendor risk patched. */
export function withTable(
  patch: Partial<RuleTable> = {},
  appliesWhen: Applicability = { table: "risk", is: ["high"] },
  base: ProcessDefinition = purchaseRequest,
): ProcessDefinition {
  return {
    ...withRequirement("legal", { appliesWhen }, base),
    tables: [{ ...vendorRisk, ...patch }],
  };
}

/** "Amount is at least 25,000 or Vendor is new". */
export const largeOrNew: Applicability = {
  any: [
    { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
    { all: [{ attribute: "vendor", is: ["new"] }] },
  ],
};
