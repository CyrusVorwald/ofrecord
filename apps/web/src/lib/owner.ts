import type { AssignmentListItem, CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";

/**
 * Who holds a pool (2), as My work's row and the requirement show it: still the pool's, which the
 * reader may take; taken by the reader, who may give it back; or taken by someone else. What the
 * reader may do, `action`, is the command's `claim-assignment` and its `release`.
 */
export type Owner =
  | { kind: "pool"; role: string | null; action: "take" }
  | { kind: "mine"; action: "release" | undefined }
  | { kind: "theirs"; actorId: string; action: undefined };

/**
 * Whose a row of My work is: the pool's while the reader may take it, the taker's once someone took
 * it, and null on an assignment that names its person, which no one takes.
 */
export function rowOwner(
  row: Pick<AssignmentListItem, "claimable" | "claimed_by" | "assignee_role">,
  reader: string,
): Owner | null {
  if (row.claimable) return { kind: "pool", role: row.assignee_role, action: "take" };
  if (row.claimed_by === reader) return { kind: "mine", action: "release" };
  if (row.claimed_by) return { kind: "theirs", actorId: row.claimed_by, action: undefined };
  return null;
}

/**
 * Whose a requirement is, by the reader's actions and the evaluation's `claimedBy`: the pool's,
 * named by the role its open pool assignment waits on, while the actions let the reader take it;
 * the reader's while they may release it; else whoever took it; null when no one did.
 */
export function requirementOwner(
  detail: Pick<CaseDetail, "assignments"> & {
    evaluation: Pick<CaseDetail["evaluation"], "actions">;
  },
  requirement: Pick<RequirementEvaluation, "id" | "claimedBy">,
  reader: string,
): Owner | null {
  const claim = detail.evaluation.actions.find(
    (a) => a.command === "claim-assignment" && a.requirementId === requirement.id,
  );
  if (claim?.release) return { kind: "mine", action: "release" };
  if (claim) {
    const pool = detail.assignments.find(
      (a) => a.requirement_id === requirement.id && a.status === "open" && a.assignee_role,
    );
    return { kind: "pool", role: pool?.assignee_role ?? null, action: "take" };
  }
  const taker = requirement.claimedBy;
  if (!taker) return null;
  return taker === reader
    ? { kind: "mine", action: undefined }
    : { kind: "theirs", actorId: taker, action: undefined };
}

/**
 * The owner in words, by name and never by role, as Linear's assignee reads: "Unassigned" for a
 * pool no one has taken (the requirement's `whoDecides` names who may), "Assigned to you",
 * "Assigned to Rowan Reviewer".
 */
export function ownerLabel(owner: Owner, nameOf: (id: string) => string | null): string {
  if (owner.kind === "pool") return "Unassigned";
  if (owner.kind === "mine") return "Assigned to you";
  return `Assigned to ${nameOf(owner.actorId) ?? "Unknown"}`;
}

/** A name's initials, its first and last words' first letters: "Rowan Reviewer" is RR, "Ada" A. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}
