import type { CaseState, PolicyVersion } from "../state.ts";

/**
 * Policy versions in force at an instant, per cited slug: `effectiveFrom <= at < effectiveUntil`.
 * When two versions overlap, the latest to take effect wins. Missing carries the Policy's name.
 */
export function policiesInForce(
  state: CaseState,
  slugs: string[],
  at: Date,
): { inForce: PolicyVersion[]; missing: string[] } {
  const inForce: PolicyVersion[] = [];
  const missing: string[] = [];
  for (const slug of slugs) {
    const candidates = state.policies
      .filter(
        (p) =>
          p.slug === slug &&
          p.effectiveFrom.getTime() <= at.getTime() &&
          (!p.effectiveUntil || p.effectiveUntil.getTime() > at.getTime()),
      )
      .sort(
        (a, b) =>
          b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
          b.versionNumber - a.versionNumber,
      );
    const version = candidates[0];
    if (version) inForce.push(version);
    else missing.push(policyName(state, slug));
  }
  return { inForce, missing };
}

export const policyName = (state: CaseState, slug: string): string =>
  state.names.policies?.[slug] ?? state.policies.find((p) => p.slug === slug)?.name ?? slug;
