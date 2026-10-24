import type { RequirementStatus } from "@ofrecord/schemas";
import type { NormalizedRequirement } from "../definition.ts";
import type { CaseState } from "../state.ts";
import { isPending } from "../status.ts";

/** What the post-pass reads of each Requirement before its blocking. */
interface Unblocked {
  spec: NormalizedRequirement;
  present: boolean;
  applies: boolean;
  baseStatus: RequirementStatus;
}

/**
 * Withdraws each task to set a participant's code once no ask held for it remains: the
 * Requirements asking them for a code are decided, waived, removed, or no longer ask for one, as
 * after a migration (wave 7). It then no longer applies, as a Condition whose decision went does.
 */
export function withdrawCodeTasks<T extends Unblocked>(
  requirements: Map<string, T>,
  state: CaseState,
): void {
  const all = [...requirements.entries()];
  const asking = (actorId: string) =>
    all.some(
      ([id, r]) =>
        r.spec.requireAccessCode &&
        r.present &&
        r.applies &&
        isPending(r.baseStatus) &&
        (state.eligibility[id] ?? []).includes(actorId),
    );
  for (const [id, task] of all) {
    const target = task.spec.completedBy?.setAccessCode;
    if (!target || !isPending(task.baseStatus)) continue;
    if (!asking(target)) requirements.set(id, { ...task, applies: false, baseStatus: "withdrawn" });
  }
}
