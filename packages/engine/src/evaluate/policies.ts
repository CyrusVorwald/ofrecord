import type { CaseState, PolicyVersion } from "../state.ts";

/**
 * Policy versions in force at an instant, per cited slug: `effectiveFrom <= at < effectiveUntil`.
 * When two versions overlap, the latest to take effect wins. Missing carries the Policy's name.
 */
export function policiesInForce(
  state: CaseState,
  slugs: string[],
  at: Date,
): { versions: PolicyVersion[]; missing: string[] } {
  const versions: PolicyVersion[] = [];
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
    if (version) versions.push(version);
    else missing.push(state.policies.find((p) => p.slug === slug)?.name ?? slug);
  }
  return { versions, missing };
}
