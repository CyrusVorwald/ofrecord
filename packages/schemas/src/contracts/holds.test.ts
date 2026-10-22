import { describe, expect, it } from "vitest";
import { holdScopeProblems } from "../hold-scope.ts";
import { placeLegalHold } from "./holds.ts";

const problems = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  r.error?.issues.map((i) => ({ path: i.path.join("."), message: i.message })) ?? [];

// What a hold must name is holdScopeProblems' to say, and hold-scope.test.ts pins its sentences;
// here, that the contract answers with them at their paths.
describe("placing a legal hold", () => {
  const base = { name: "Ferncliff audit", kind: "litigation", reason: "Notice of claim, 3 May." };
  const id = "0190a000-0000-7000-8000-000000000001";

  it("answers the scope's problems at their paths, as holdScopeProblems words them", () => {
    const scope = {
      whole_organization: false,
      case_ids: [],
      meeting_ids: [],
      custodian_actor_ids: [],
    };
    expect(problems(placeLegalHold.input.safeParse(base))).toEqual(holdScopeProblems(scope));
    expect(placeLegalHold.input.safeParse({ ...base, custodian_actor_ids: [id] }).success).toBe(
      true,
    );
  });

  it("needs a reason", () => {
    expect(
      problems(placeLegalHold.input.safeParse({ ...base, reason: " ", case_ids: [id] })),
    ).toEqual([{ path: "reason", message: "Enter a reason." }]);
  });
});
