import { describe, expect, it } from "vitest";
import { confirmationText } from "./confirmation.ts";

describe("confirmation text", () => {
  it("fills the template with its variables, the engine's consequence among them", () => {
    expect(
      confirmationText("{outcome} {difference}", {
        outcome: "Approve",
        difference: "satisfies Budget review.",
      }),
    ).toBe("Approve satisfies Budget review.");
    expect(confirmationText("Adding {document} {difference}", { difference: "x." })).toBe(
      "Adding x.",
    );
  });

  it("keeps one full stop after a reason that ends with its own", () => {
    const template = "Closing {case} ends it as closed. Reason: {reason}.";
    expect(confirmationText(template, { case: "Case 4", reason: "Done." })).toBe(
      "Closing Case 4 ends it as closed. Reason: Done.",
    );
    expect(confirmationText(template, { case: "Case 4", reason: "Done" })).toBe(
      "Closing Case 4 ends it as closed. Reason: Done.",
    );
  });

  it("leaves what a person typed and names as authored", () => {
    expect(
      confirmationText("Closing {case} ends it as closed. Reason: {reason}.", {
        case: "Notes...",
        reason: "Wait... then go",
      }),
    ).toBe("Closing Notes... ends it as closed. Reason: Wait... then go.");
  });
});
