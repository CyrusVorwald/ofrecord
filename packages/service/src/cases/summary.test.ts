import { describe, expect, it } from "vitest";
import { keyFactsOf } from "./summary.ts";

describe("keyFactsOf", () => {
  const fact = (slug: string) => ({ slug, label: slug, value: `${slug} value` });
  const facts = ["uei", "fain", "award_date", "start", "amount", "end", "audit"].map(fact);

  it("takes the facts the process names, in its order, and leaves the rest in theirs", () => {
    const { key, rest } = keyFactsOf(facts, ["amount", "end", "audit", "missing"]);
    expect(key.map((f) => f.slug)).toEqual(["amount", "end", "audit"]);
    expect(rest.map((f) => f.slug)).toEqual(["uei", "fain", "award_date", "start"]);
  });

  it("takes the first four when the process names none", () => {
    for (const named of [undefined, []]) {
      const { key, rest } = keyFactsOf(facts, named);
      expect(key.map((f) => f.slug)).toEqual(["uei", "fain", "award_date", "start"]);
      expect(rest).toHaveLength(3);
    }
  });
});
