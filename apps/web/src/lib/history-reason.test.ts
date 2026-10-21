import { describe, expect, it } from "vitest";
import { withoutReason } from "./history-reason";

describe("withoutReason", () => {
  it("takes the reason the engine wrote out of the sentence, which the row says under it", () => {
    expect(withoutReason("Ana Ruiz waived Legal review by email: x.", "x")).toBe(
      "Ana Ruiz waived Legal review by email.",
    );
    expect(
      withoutReason(
        "You added Expedited sign-off through the API: Urgent: the vendor holds this price. Open: Approval and Expedited sign-off.",
        "Urgent: the vendor holds this price.",
      ),
    ).toBe("You added Expedited sign-off through the API. Open: Approval and Expedited sign-off.");
  });

  it("keeps a condition's text and drops the reason after it", () => {
    expect(
      withoutReason(
        "Ana Ruiz chose Approve with conditions on Legal review: Provide the insurance certificate. Looks fine otherwise.",
        "Looks fine otherwise",
      ),
    ).toBe(
      "Ana Ruiz chose Approve with conditions on Legal review: Provide the insurance certificate.",
    );
  });

  it("leaves the sentence whole when the reason is none or not in it", () => {
    expect(withoutReason("Ana Ruiz chose Approve on Budget review.", null)).toBe(
      "Ana Ruiz chose Approve on Budget review.",
    );
    expect(withoutReason("Ana Ruiz chose Approve on Budget review.", "Within budget")).toBe(
      "Ana Ruiz chose Approve on Budget review.",
    );
    // A reason that is only a part of a longer one is not cut out.
    expect(
      withoutReason("Ana Ruiz waived Legal review: covered by the agreement.", "covered"),
    ).toBe("Ana Ruiz waived Legal review: covered by the agreement.");
  });
});
