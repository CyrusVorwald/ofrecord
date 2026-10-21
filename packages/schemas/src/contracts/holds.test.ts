import { describe, expect, it } from "vitest";
import { placeLegalHold } from "./holds.ts";

const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.success ? [] : (r.error?.issues.map((i) => i.message) ?? []);

describe("placing a legal hold", () => {
  const base = { name: "Ferncliff audit", kind: "litigation", reason: "Notice of claim, 3 May." };
  const id = "0190a000-0000-7000-8000-000000000001";

  it("needs a case, a meeting, or a person to hold", () => {
    expect(messages(placeLegalHold.input.safeParse(base))).toEqual([
      "Choose at least one case, meeting, or person, or words, to hold.",
    ]);
    expect(placeLegalHold.input.safeParse({ ...base, custodian_actor_ids: [id] }).success).toBe(
      true,
    );
  });

  it("keeps the last day on or after the first, and either may be open", () => {
    const held = { ...base, case_ids: [id] };
    expect(
      messages(
        placeLegalHold.input.safeParse({ ...held, starts_on: "2026-06-01", ends_on: "2026-05-01" }),
      ),
    ).toEqual(["The last day is on or after the first."]);
    expect(placeLegalHold.input.safeParse({ ...held, ends_on: "2026-05-01" }).success).toBe(true);
  });

  it("needs a reason", () => {
    expect(
      messages(placeLegalHold.input.safeParse({ ...base, reason: " ", case_ids: [id] })),
    ).toEqual(["Enter a reason."]);
  });

  it("holds the whole organization alone, naming nothing else", () => {
    expect(placeLegalHold.input.safeParse({ ...base, whole_organization: true }).success).toBe(
      true,
    );
    expect(
      messages(
        placeLegalHold.input.safeParse({ ...base, whole_organization: true, case_ids: [id] }),
      ),
    ).toEqual(["A hold on the whole organization names no cases, meetings, or people."]);
  });
});
