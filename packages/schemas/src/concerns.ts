/**
 * The concerns a decision is made beside (clarity critique, decider): each Check run that found a
 * concern on the case's current Evidence and on its Requirements, once each, a hidden result
 * (null while sampled) left out. The one count the emailed page, the decide notice, the chat card,
 * and bulk decide read, so none counts them its own way.
 */
export interface ShownCheck {
  check_run_id: string;
  result: string | null;
}

export function shownConcerns<C extends ShownCheck>(
  evidence: readonly { superseded_by_evidence_id: string | null; checks: readonly C[] }[],
  requirementChecks: Readonly<Record<string, readonly C[]>>,
): C[] {
  const all = [
    ...evidence.filter((e) => e.superseded_by_evidence_id === null).flatMap((e) => e.checks),
    ...Object.values(requirementChecks).flat(),
  ];
  const seen = new Set<string>();
  return all.filter((c) => {
    if (c.result !== "concern" || seen.has(c.check_run_id)) return false;
    seen.add(c.check_run_id);
    return true;
  });
}
