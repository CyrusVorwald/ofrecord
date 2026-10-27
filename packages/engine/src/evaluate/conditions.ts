/**
 * Conditions (2; docs/process-definition.md, Conditions): a `satisfies_with_condition` Decision
 * adds two Requirements of origin `condition` by the ordinary `added` change, the owner's and the
 * verifier's; they block only what their Outcome named, and while open they are withdrawn with the
 * Decision that set them.
 */

import type { ConditionSpec, Requirement } from "@ofrecord/schemas";
import type { CaseState, Change, Decision } from "../state.ts";
import { isActive, isHeld } from "../status.ts";
import { supersededAt } from "./decisions.ts";
import type { RequirementAnalysis } from "./requirements.ts";

type Blocks = ConditionSpec["blocks"];

/** What a Requirement of a Condition knows of it: the Condition's id, the Decision that set it, and what it blocks. */
export interface ConditionLink {
  id: string;
  decision: Decision;
  blocks: Blocks;
}

/**
 * A Condition's id, "legal-condition-1" for the first set on Legal review, and its Requirements'
 * ids, which add "-provide" and "-verify"; no Requirement of a definition may take one of those.
 */
export const conditionId = (requirementId: string, n: number): string =>
  `${requirementId}-condition-${n}`;
export const provideOf = (id: string): string => `${id}-provide`;
export const verifyOf = (id: string): string => `${id}-verify`;
export const isConditionPart = (id: string): boolean =>
  /-condition-[1-9]\d*-(provide|verify)$/.test(id);

/** The verifier's Requirement as people read it (wave 7, EMA-X3): "Confirm the condition was met: Send the ledger". */
const confirmCondition = (text: string): string => `Confirm the condition was met: ${text}`;

/**
 * The two Requirements a Decision on `requirementId` creates under `condition` with the decider's
 * `text`, numbered after the Conditions already set on it: the owner's submission, named by the
 * text and described by the hint, with the deadline and the escalation the author gave, and the
 * verifier's acknowledgement, which waits for it, is decided by someone else, and may send it back.
 */
export function conditionRequirements(
  state: CaseState,
  requirementId: string,
  condition: ConditionSpec,
  text: string,
): [Requirement, Requirement] {
  const setting = new Set(
    state.changes.flatMap((c) =>
      c.kind === "added" && c.origin === "condition" ? [c.decisionId] : [],
    ),
  );
  const n = state.decisions.filter((d) => setting.has(d.id) && d.requirementId === requirementId);
  const id = conditionId(requirementId, n.length + 1);
  const provide: Requirement = {
    id: provideOf(id),
    name: text,
    kind: "submission",
    description: condition.text,
    satisfiedBy: { any: true },
    assignment: condition.owner,
    enforcement: "mandatory",
    ...(condition.requires ? { requires: condition.requires } : {}),
    // Its deadline counts from its opening, which is the Decision's instant.
    ...(condition.deadlineDays ? { deadlineHours: condition.deadlineDays * 24 } : {}),
    ...(condition.escalation ? { escalation: condition.escalation } : {}),
  };
  const verify: Requirement = {
    id: verifyOf(id),
    name: confirmCondition(text),
    kind: "acknowledgement",
    dependsOn: [provide.id],
    distinctFrom: [provide.id],
    outcomes: [
      { name: "Accept", effect: "satisfies" },
      { name: "Return", effect: "returns", returns: [provide.id] },
    ],
    satisfiedBy: { any: true },
    assignment: condition.verifier,
    enforcement: "mandatory",
  };
  return [provide, verify];
}

/** The Condition an `added` change of origin `condition` belongs to; undefined for any other. */
export function conditionLink(
  c: Change & { kind: "added" },
  state: CaseState,
): ConditionLink | undefined {
  if (c.origin !== "condition") return undefined;
  return {
    id: c.requirementId.slice(0, c.requirementId.lastIndexOf("-")),
    decision: state.decisions.find((d) => d.id === c.decisionId) as Decision,
    blocks: c.blocks as Blocks,
  };
}

type Linked = Pick<RequirementAnalysis, "id" | "condition" | "present" | "applies" | "baseStatus">;

/** Met once the verifier's Requirement is satisfied or waived. */
export const isMet = (verify: Linked | undefined): boolean =>
  verify?.baseStatus === "satisfied" || verify?.baseStatus === "waived";

/**
 * Withdraws the Requirements of each Condition still open whose Decision is superseded, by whatever
 * supersedes it, or whose Requirement it was set on does not apply: they read as Requirements that
 * stopped applying after they opened. A Condition already met stays met.
 */
export function withdrawConditions<T extends Linked>(
  requirements: Map<string, T>,
  state: CaseState,
): void {
  for (const a of [...requirements.values()]) {
    const link = a.condition;
    if (!link || isMet(requirements.get(verifyOf(link.id)))) continue;
    if (
      supersededAt(state, link.decision) ||
      !isActive(requirements.get(link.decision.requirementId))
    )
      requirements.set(a.id, { ...a, applies: false, baseStatus: "withdrawn" });
  }
}

/**
 * Whether an open Condition, read from its verifier's Requirement, holds what `holds` asks of what
 * it blocks: a Milestone it names, or under `closure` every final one and `close-case`.
 */
export const conditionHolds = (a: Linked, holds: (blocks: Blocks) => boolean): boolean =>
  !!a.condition &&
  a.id === verifyOf(a.condition.id) &&
  a.present &&
  !isHeld(a.baseStatus) &&
  holds(a.condition.blocks);
