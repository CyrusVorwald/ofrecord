import type { Body } from "./command";
import { sameValue } from "./same-value";

// What a decision's dry run answers for (docs/client/case-page.md, The Case page): the Outcome,
// the asks, the condition, and the reasons to submit past a held Check, never the reason's words,
// which change nothing a dry run reports.

type Decide = Body<"decide">;

/**
 * The part of a decision's body its confirmation depends on: the body less its reason, and an ask
 * in the reviewer's own words by its presence, not its words, since the engine reads only what an
 * ask is about.
 */
export function consequenceOf(body: Decide): Omit<Decide, "rationale"> {
  const { rationale: _words, ...rest } = body;
  if (!rest.asks) return rest;
  return {
    ...rest,
    asks: rest.asks.map((a) => ("other" in a.about ? { ...a, text: "" } : a)),
  };
}

/** Whether a dry run asked for `asked` answers a press that sends `body`. */
export const sameConsequence = (asked: Decide | null | undefined, body: Decide) =>
  !!asked && sameValue(consequenceOf(asked), consequenceOf(body));
