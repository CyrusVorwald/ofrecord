import type { EvidenceCheck } from "@ofrecord/schemas";
import { shownConcerns } from "@ofrecord/schemas/concerns";

/**
 * A concern a decision is made beside (clarity critique, decider): its run, its Check's name, and
 * what a person reads of it, the engine's reviewer sentences then how often reviewers agreed with
 * the Check, never the model's confidence (DECISIONS.md, what a check's result says to a person).
 */
export interface Concern {
  id: string;
  name: string;
  sentence: string;
  /** How often reviewers agreed with the Check, its own sentence; null where it has none to say. */
  trackRecord: string | null;
}

/** The concerns of a case as read, from its current Evidence's and Requirements' Check views. */
export const concernsFrom = (
  evidence: readonly { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
  requirementChecks: Readonly<Record<string, EvidenceCheck[]>>,
): Concern[] =>
  shownConcerns(evidence, requirementChecks).map((c) => ({
    id: c.check_run_id,
    name: c.check_name,
    sentence: [...c.reviewer_sentences, c.track_record].filter(Boolean).join(" "),
    trackRecord: c.track_record,
  }));
