import { noDifference } from "@ofrecord/engine";
import { describe, expect, it } from "vitest";
import { confirmationText } from "./confirmation.ts";

describe("confirmation text", () => {
  it("fills the template, then the difference or the engine's sentence for none", () => {
    const template = "Choose {outcome} on {requirement} for {case}. {difference}";
    const vars = { outcome: "Approve", requirement: "Budget review", case: "Case 4" };
    expect(confirmationText(template, vars)).toBe(
      "Choose Approve on Budget review for Case 4. Nothing else changes.",
    );
    expect(confirmationText(template, vars, noDifference())).toBe(
      "Choose Approve on Budget review for Case 4. Nothing about this case changes.",
    );
  });

  it("keeps one full stop after a reason that ends with its own", () => {
    expect(confirmationText("Close {case}: {reason}.", { case: "Case 4", reason: "Done." })).toBe(
      "Close Case 4: Done.",
    );
    expect(confirmationText("Close {case}: {reason}.", { case: "Case 4", reason: "Done" })).toBe(
      "Close Case 4: Done.",
    );
  });
});
