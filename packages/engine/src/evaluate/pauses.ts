import { isSatisfying, type NormalizedRequirement } from "../definition.ts";
import type { CaseState, Change } from "../state.ts";

/**
 * A pause of a Requirement's deadline while a Return it made waits on the other side
 * (docs/process-definition.md, Deadlines; owner decision 2026-10-21): from the Return's instant until
 * everything it returned is back, read from the history alone, so a read as of any instant and the
 * Audit package say the same.
 */
export interface Pause {
  /** The Return's Decision. */
  decisionId: string;
  since: Date;
  /** When everything it returned was satisfied or waived again, or the pause otherwise ended; absent while it runs. */
  until?: Date;
  /** The Requirements it returned, by id, name, and kind, which a paused deadline waits for. */
  waitingFor: { id: string; name: string; kind: NormalizedRequirement["kind"] }[];
}

type Returned = Change & { kind: "returned" };

/** How many satisfying Decisions by distinct deciders a Requirement needs. */
function neededOf(spec: NormalizedRequirement | undefined, state: CaseState, id: string): number {
  if (!spec) return 1;
  if ("atLeast" in spec.satisfiedBy) return spec.satisfiedBy.atLeast;
  if ("all" in spec.satisfiedBy) return Math.max(1, state.eligibility[id]?.length ?? 1);
  return 1;
}

/**
 * The first instant after `sequence` at which Requirement `id` was held again: satisfied by enough
 * distinct deciders since its last reset, waived, or removed. A later Return or reopen of it starts
 * the count again. Undefined while it has not been.
 */
function heldAgainAt(
  id: string,
  sequence: number,
  state: CaseState,
  spec: NormalizedRequirement | undefined,
): Date | undefined {
  const needed = neededOf(spec, state, id);
  type Step = { sequence: number; at: Date; held?: true; reset?: true; decider?: string };
  const steps: Step[] = [
    ...state.changes.flatMap((c): Step[] => {
      if (c.sequence <= sequence || !("requirementId" in c) || c.requirementId !== id) return [];
      if (c.kind === "waived" || c.kind === "removed")
        return [{ sequence: c.sequence, at: c.at, held: true }];
      if (c.kind === "returned" || c.kind === "reopened")
        return [{ sequence: c.sequence, at: c.at, reset: true }];
      return [];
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

/** The first change after `sequence` that ends a pause of `id` whatever was returned: its reset, or the case's end. */
function endedAt(id: string, sequence: number, state: CaseState): Date | undefined {
  return state.changes.find(
    (c) =>
      c.sequence > sequence &&
      (c.kind === "ended" ||
        ((c.kind === "reopened" || c.kind === "removed") && c.requirementId === id)),
  )?.at;
}

/**
 * The pauses of Requirement `id`'s deadline since it opened at `openedAt`, oldest first: one for
 * each Return it made, from the Return until every Requirement the Return named was held again, or
 * it was reset, or the case ended, whichever came first.
 */
export function pausesOf(
  id: string,
  state: CaseState,
  specOf: (id: string) => NormalizedRequirement | undefined,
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
    const backAt = returns.map((c) =>
      heldAgainAt(c.requirementId, c.sequence, state, specOf(c.requirementId)),
    );
    const back = backAt.every((at) => at !== undefined)
      ? new Date(Math.max(...backAt.map((at) => at.getTime())))
      : undefined;
    const ended = endedAt(id, first.sequence, state);
    const until = [back, ended]
      .filter((at): at is Date => at !== undefined)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      decisionId,
      since: first.at,
      ...(until ? { until } : {}),
      waitingFor: returns.map((c) => {
        const spec = specOf(c.requirementId);
        return {
          id: c.requirementId,
          name: spec?.name ?? c.requirementId,
          kind: spec?.kind ?? "submission",
        };
      }),
    };
  });
}
