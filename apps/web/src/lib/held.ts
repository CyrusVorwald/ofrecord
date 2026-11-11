import type { CheckOverrideReasonKind, HeldCheck, Issue } from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { useState } from "react";
import { ApiError } from "./api";
import type { Body } from "./command";
import { sameValue } from "./same-value";

// A submit a Check holds, and the reasons to submit past it (docs/client/checks.md, Checks).

/** A reason as typed: its kind, once chosen, and the text for more. */
export interface Reason {
  kind?: CheckOverrideReasonKind;
  text: string;
}

type Override = NonNullable<Body<"start-case">["check_overrides"]>[number];

/** A body a submit or its dry run sent, with the reasons it carried. */
type Sent = { check_overrides?: Override[] | undefined } | null | undefined;

/**
 * The Checks the last `check-held` answer listed that `holds` keeps, and the reasons given for them,
 * kept by Check so they survive a `check-stale` and match the runs of the next answer. `extra(outcome)`
 * is what the submit sends for `satisfying`, the Outcome that submits (always for `start-case`).
 */
export function useHeldSubmit(
  error: unknown,
  {
    satisfying,
    holds = () => true,
  }: { satisfying?: string | undefined; holds?: (held: HeldCheck) => boolean } = {},
) {
  const [seen, setSeen] = useState({ answer: null as unknown, held: [] as HeldCheck[] });
  const [reasons, setReasons] = useState<Record<string, Reason>>({});
  // A new answer, as it arrives: a hold lists its Checks, a stale submit clears them.
  if (error !== seen.answer && error instanceof ApiError) {
    const code = error.refusal?.code;
    const held = code === "check-held" ? (error.checks ?? []) : seen.held;
    setSeen({ answer: error, held: code === "check-stale" ? [] : held });
  }
  const held = seen.held.filter(holds);
  const overrides = held.flatMap((h): Override[] => {
    const reason = reasons[h.check_id];
    if (!reason?.kind) return [];
    const text = reason.text.trim() ? { reason: reason.text } : {};
    return [{ check_run_id: h.check_run_id, reason_kind: reason.kind, ...text }];
  });
  /** The held run whose reason a 400 that answered `sent` names, while that reason is as sent. */
  const runOf = ({ path: [at, index, field] }: Issue, sent: Sent) => {
    const was = sent?.check_overrides?.[Number(index)];
    const now = overrides.find((o) => o.check_run_id === was?.check_run_id);
    const same = sameValue(was, now);
    return at === "check_overrides" && field === "reason" && same ? was?.check_run_id : undefined;
  };
  return {
    held,
    reasons,
    setReason: (checkId: string, patch: Partial<Reason>) =>
      setReasons((was) => ({ ...was, [checkId]: { text: "", ...was[checkId], ...patch } })),
    overriding: overrides.length > 0,
    /** What a submit with `outcome` carries: the reasons, for the Outcome that submits. */
    extra: (outcome?: string): { check_overrides?: Override[] } =>
      overrides.length && (satisfying === undefined || outcome === satisfying)
        ? { check_overrides: overrides }
        : {},
    runOf,
    /**
     * `error`, answering `sent`, when it says more than the held groups show: neither a refusal,
     * which the press answers, nor a 400 whose every issue a reason's field shows.
     */
    beyond: (error: unknown, sent: Sent) =>
      error instanceof ApiError &&
      (error.refusal || error.issues?.every((issue) => runOf(issue, sent)))
        ? undefined
        : error,
    /** Each problem the answers to the bodies sent name at a reason's text, by the held run. */
    problemsOf: (...answers: [unknown, Sent][]) => {
      const found: Record<string, string> = {};
      for (const [e, sent] of answers)
        for (const issue of e instanceof ApiError ? (e.issues ?? []) : []) {
          const run = runOf(issue, sent);
          if (run) found[run] ??= issue.message;
        }
      return found;
    },
  };
}
export type HeldSubmit = ReturnType<typeof useHeldSubmit>;

/**
 * Whether a press on `outcome` confirms by showing (tier 4): on a review or approval, or while it
 * carries reasons to submit past a held Check, which a Return never does.
 */
export const confirmsByShowing = (kind: string, held: HeldSubmit, outcome?: string) =>
  isJudgement(kind) || "check_overrides" in held.extra(outcome);
