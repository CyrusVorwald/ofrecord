import type { CaseState } from "../state.ts";
import { joinNames } from "../text.ts";
import { actorName } from "./names.ts";
import type { RequirementAnalysis } from "./requirements.ts";

/**
 * Asks held for an access code (wave 7; docs/security.md, the access code): a Requirement that asks
 * a party's people for a code waits, for each of them with no code they can use (`withoutCode`),
 * on whoever sets it, not on them, since their email waits for it.
 */

/** Of the people a Requirement waits on, those whose ask waits for their access code. */
export function heldFor(a: RequirementAnalysis, state: CaseState, waiting: string[]): string[] {
  if (!a.spec.requireAccessCode || !state.withoutCode?.length) return [];
  const held = state.withoutCode;
  return waiting.filter((id) => held.includes(id));
}

/** The task OfRecord raised to set `actorId`'s code, while it is on the case: its id. */
const taskFor = (state: CaseState, actorId: string): string | undefined => {
  const added = state.changes.findLast(
    (c) => c.kind === "added" && c.spec?.completedBy?.setAccessCode === actorId,
  );
  if (added?.kind !== "added") return undefined;
  const removed = state.changes.some(
    (c) =>
      c.kind === "removed" &&
      c.requirementId === added.requirementId &&
      c.sequence > added.sequence,
  );
  return removed ? undefined : added.requirementId;
};

/**
 * Who sets the codes of `held`: the people OfRecord's task asks, each of whom may set one; none
 * until the task is raised, since only the service knows who may.
 */
const settersOf = (state: CaseState, held: string[]): string[] => [
  ...new Set(
    held.flatMap((id) => {
      const task = taskFor(state, id);
      return task ? (state.eligibility[task] ?? []) : [];
    }),
  ),
];

/**
 * Whom a Requirement waits on while every person it waits on waits for their access code, after
 * "Waiting on": "you to set the access code Dana Reyes of Ferncliff Housing Alliance needs", "Avery
 * Admin to set the access codes Dana Reyes and Sam Lee need"; null when someone it asks can act now.
 */
export function heldWords(
  a: RequirementAnalysis,
  state: CaseState,
  waiting: string[],
  reader?: string,
): string | null {
  const held = heldFor(a, state, waiting);
  if (!held.length || held.length < waiting.length) return null;
  return codeHoldWords({
    held,
    setters: settersOf(state, held),
    actors: state.names.actors,
    reader,
  });
}

/**
 * The words for an ask held for its code, after "Waiting on", the one wording the case page and a
 * list row share: whoever sets it, the reader first as "you", then whose code: "you to set the
 * access code Dana Reyes of Ferncliff Housing Alliance needs"; "someone" before a task asks anyone.
 */
export function codeHoldWords(input: {
  held: readonly string[];
  setters: readonly string[];
  actors: Record<string, string>;
  reader?: string | undefined;
}): string {
  const { actors, reader } = input;
  const names = input.held.map((id) => actorName(actors, id));
  // A participant's name carries their Party, so the code is named before them.
  const codes =
    names.length === 1
      ? `the access code ${names[0]} needs`
      : `the access codes ${joinNames(names)} need`;
  const setters = [...input.setters]
    .sort((x, y) => Number(y === reader) - Number(x === reader))
    .map((id) => actorName(actors, id, reader));
  return `${setters.length ? joinNames(setters, "or") : "someone"} to set ${codes}`;
}
