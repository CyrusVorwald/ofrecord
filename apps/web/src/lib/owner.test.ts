import type { Action, AssignmentRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { initialsOf, ownerLabel, requirementOwner, rowOwner } from "./owner";

const reader = "ada";
const names = (id: string) => ({ rowan: "Rowan Reviewer" })[id] ?? null;

describe("whose a row of My work is", () => {
  const row = (fields: Partial<Parameters<typeof rowOwner>[0]> = {}) => ({
    claimable: false,
    claimed_by: null,
    assignee_role: "Approver",
    ...fields,
  });

  it("is the pool's while the reader may take it, the taker's once taken, and no one's when named", () => {
    expect(rowOwner(row({ claimable: true }), reader)).toEqual({
      kind: "pool",
      role: "Approver",
      action: "take",
    });
    expect(rowOwner(row({ claimed_by: reader }), reader)).toEqual({
      kind: "mine",
      action: "release",
    });
    expect(rowOwner(row({ claimed_by: "rowan" }), reader)).toEqual({
      kind: "theirs",
      actorId: "rowan",
      action: undefined,
    });
    expect(rowOwner(row({ assignee_role: null }), reader)).toBeNull();
  });
});

describe("whose a requirement is", () => {
  const take: Action = {
    command: "claim-assignment",
    requirementId: "legal",
    authority: "eligibility",
  };
  const pool = { requirement_id: "legal", status: "open", assignee_role: "Legal" } as AssignmentRow;
  const detail = (actions: Action[], assignments: AssignmentRow[] = [pool]) => ({
    assignments,
    evaluation: { actions },
  });

  it("is the pool's by its role while the reader may take it, and the reader's to release", () => {
    expect(requirementOwner(detail([take]), { id: "legal" }, reader)).toEqual({
      kind: "pool",
      role: "Legal",
      action: "take",
    });
    expect(requirementOwner(detail([take], []), { id: "legal" }, reader)).toMatchObject({
      role: null,
    });
    expect(
      requirementOwner(
        detail([{ ...take, release: true }]),
        { id: "legal", claimedBy: reader },
        reader,
      ),
    ).toEqual({ kind: "mine", action: "release" });
  });

  it("names whoever took it, and no one when no one did or for another requirement", () => {
    expect(requirementOwner(detail([]), { id: "legal", claimedBy: "rowan" }, reader)).toEqual({
      kind: "theirs",
      actorId: "rowan",
      action: undefined,
    });
    expect(requirementOwner(detail([]), { id: "legal", claimedBy: reader }, reader)).toEqual({
      kind: "mine",
      action: undefined,
    });
    expect(requirementOwner(detail([]), { id: "legal" }, reader)).toBeNull();
    expect(requirementOwner(detail([take]), { id: "budget" }, reader)).toBeNull();
  });
});

describe("the owner in words", () => {
  it("says unassigned, you, or the name of whoever was assigned, never a role", () => {
    expect(ownerLabel({ kind: "pool", role: "Approver", action: "take" }, names)).toBe(
      "Unassigned",
    );
    expect(ownerLabel({ kind: "pool", role: null, action: "take" }, names)).toBe("Unassigned");
    expect(ownerLabel({ kind: "mine", action: "release" }, names)).toBe("Assigned to you");
    expect(ownerLabel({ kind: "theirs", actorId: "rowan", action: undefined }, names)).toBe(
      "Assigned to Rowan Reviewer",
    );
    expect(ownerLabel({ kind: "theirs", actorId: "gone", action: undefined }, names)).toBe(
      "Assigned to Unknown",
    );
  });

  it("gives a name's initials", () => {
    expect(initialsOf("Rowan Reviewer")).toBe("RR");
    expect(initialsOf("ada de la Cruz")).toBe("AC");
    expect(initialsOf("  Ada  ")).toBe("A");
    expect(initialsOf("")).toBe("");
  });
});
