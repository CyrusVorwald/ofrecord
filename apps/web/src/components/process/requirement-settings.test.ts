import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { evidenceSummary } from "./requirement-settings";

const step = (requires: Requirement["requires"]): Requirement => ({
  id: "budget",
  name: "Budget review",
  kind: "review",
  satisfiedBy: { any: true },
  assignment: { role: "Finance" },
  requires,
});

describe("evidenceSummary", () => {
  it("names each document type by its name, never its id (final review S10)", () => {
    const names: Record<string, string> = { quote: "Signed quote" };
    expect(
      evidenceSummary(
        step({
          evidence: { min: 2 },
          documents: [{ type: "quote", min: 2, role: "the vendor's" }],
        }),
        (slug) => names[slug] ?? slug,
      ),
    ).toBe("at least 2 items of evidence and Signed quote at least 2 as the vendor's");
  });

  it("says nothing beyond the documents when it asks for none", () => {
    expect(evidenceSummary(step(undefined), (slug) => slug)).toBe("None beyond its documents");
  });
});
