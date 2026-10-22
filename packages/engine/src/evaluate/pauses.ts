import { isSatisfying, type NormalizedRequirement } from "../definition.ts";
import type { CaseState, Change } from "../state.ts";
import { isHeld } from "../status.ts";
import type { DecisionAnalysis } from "./decisions.ts";

/**
 * A pause of a Requirement's deadline while a Return it made waits on the other side
 * (docs/process-definition.md, Deadlines; owner decision 2026-10-21): from the Return's instant until
 * every Requirement it named is held again, by the same test that blocks the returning Requirement
 * (`isHeld`: satisfied, waived, withdrawn, removed, or not applicable), read from the history alone,
 * so a read as of any instant and the Audit package say the same.
 */
export interface Pause {
  /** The Return's Decision. */
  decisionId: string;
  since: Date;
  /** When everything it returned was held again, or the returning Requirement was reset; absent while it runs. */
  until?: Date;
  /** The Requirements it returned, by id, name, and kind, which a paused deadline waits for. */
  waitingFor: { id: string; name: string; kind: NormalizedRequirement["kind"] }[];
}

type Returned = Change & { kind: "returned" };

/** What `pausesOf` reads of each Requirement of the Case, as the analysis before blocking has it. */
export interface Target {
  spec: NormalizedRequirement;
  present: boolean;
  applies: boolean;
  baseStatus: Parameters<typeof isHeld>[0];
  decisions: Pick<DecisionAnalysis, "counted" | "deciders" | "needed">;
  waiver?: { at: Date } | undefined;
  removedBy?: { at: Date } | undefined;
}

/**
 * The first instant after `sequence` at which a satisfying Decision, a waiver, or a removal held
 * Requirement `id` again, counted as `analyzeDecisions` counts them (distinct deciders, a later
 * Return or reopen of it starting the count again). Undefined when none did.
 */
function heldByActAt(id: string, sequence: number, state: CaseState, needed: number) {
  type Step = { sequence: number; at: Date; held?: true; reset?: true; decider?: string };
  const steps: Step[] = [
    ...state.changes.flatMap((c): Step[] => {
      if (c.sequence <= sequence || !("requirementId" in c) || c.requirementId !== id) return [];
      if (c.kind === "waived" || c.kind === "removed")
        return [{ sequence: c.sequence, at: c.at, held: true }];
      return c.kind === "returned" || c.kind === "reopened"
        ? [{ sequence: c.sequence, at: c.at, reset: true }]
        : [];
    }),
    ...state.decisions.flatMap((d): Step[] =>
      d.sequence > sequence &&
      d.requirementId === id &&
      d.kind === "decide" &&
      isSatisfying(d.effect)
        ? [{ sequence: d.sequence, at: d.at, decider: d.deciderId }]
        : [],
    ),
  ].sort((a, b) => a.sequence - b.sequence);
  let deciders = new Set<string>();
  for (const step of steps) {
    if (step.held) return step.at;
    if (step.reset) deciders = new Set();
    if (step.decider) deciders.add(step.decider);
    if (deciders.size >= needed) return step.at;
  }
  return undefined;
}

/**
 * Since when a Requirement held now has been held by a route no act records: it stopped applying,
 * by the latest change after `sequence` to a fact its applicability reads (the change that left it
 * not applying, since it does not apply now), else by the latest change of any kind after it.
 */
function heldByStateSince(target: Target, sequence: number, state: CaseState): Date | undefined {
  const after = <T extends { sequence: number }>(list: readonly T[]) =>
    list.filter((x) => x.sequence > sequence);
  const candidates = target.applies
    ? [...after(state.factChanges), ...after(state.changes)]
    : after(state.factChanges).filter((f) => target.spec.reads.includes(f.attribute));
  return candidates.sort((a, b) => b.sequence - a.sequence)[0]?.at;
}

/** When Requirement `id`, returned at `sequence`, was held again; undefined while it is not. */
function backAt(id: string, sequence: number, state: CaseState, target: Target | undefined) {
  if (!target) return undefined;
  const byAct = heldByActAt(id, sequence, state, Math.max(1, target.decisions.needed));
  if (byAct) return byAct;
  return isHeld(target.baseStatus) ? heldByStateSince(target, sequence, state) : undefined;
}

/** The first act after `sequence` that resets the returning Requirement or starts its next Decision. */
function resetAt(id: string, sequence: number, state: CaseState): Date | undefined {
  const reset = state.changes.find(
    (c) =>
      c.sequence > sequence &&
      (c.kind === "reopened" || c.kind === "removed") &&
      c.requirementId === id,
  );
  const decided = state.decisions.find((d) => d.sequence > sequence && d.requirementId === id);
  return [reset?.at, decided?.at]
    .filter((at): at is Date => at !== undefined)
    .sort((a, b) => a.getTime() - b.getTime())[0];
}

/**
 * The pauses of Requirement `id`'s deadline since it opened at `openedAt`, oldest first: one for
 * each Return it made. A Return the blocking still waits for (`pending`) runs; any other ended when
 * every Requirement it named was held again, or the returning Requirement was reset or decided
 * again, whichever came first. An end of the case suspends nothing: a case that ends and reopens
 * while the Return waits is still paused.
 */
export function pausesOf(
  id: string,
  state: CaseState,
  targets: ReadonlyMap<string, Target>,
  pending: readonly Returned[],
  openedAt: Date | undefined,
): Pause[] {
  if (!openedAt) return [];
  const byDecision = Map.groupBy(
    state.changes.filter(
      (c): c is Returned =>
        c.kind === "returned" && c.byRequirementId === id && c.at.getTime() >= openedAt.getTime(),
    ),
    (c) => c.decisionId,
  );
  return [...byDecision].map(([decisionId, returns]) => {
    const first = returns[0] as Returned;
    const waitingFor = returns.map((c) => {
      const spec = targets.get(c.requirementId)?.spec;
      return {
        id: c.requirementId,
        name: spec?.name ?? c.requirementId,
        kind: spec?.kind ?? ("submission" as const),
      };
    });
    if (pending.some((p) => p.decisionId === decisionId))
      return { decisionId, since: first.at, waitingFor };
    const back = returns.map((c) =>
      backAt(c.requirementId, c.sequence, state, targets.get(c.requirementId)),
    );
    const allBack = back.every((at) => at !== undefined)
      ? new Date(Math.max(...back.map((at) => (at as Date).getTime())))
      : undefined;
    const until =
      [allBack, resetAt(id, first.sequence, state)]
        .filter((at): at is Date => at !== undefined)
        .sort((a, b) => a.getTime() - b.getTime())[0] ?? first.at;
    return { decisionId, since: first.at, until, waitingFor };
  });
}
