import type { ReferenceTargetKind } from "@ofrecord/schemas";

/** The kinds as the picker groups them, in the order it lists them. */
export const targetKindLabels: Record<ReferenceTargetKind, string> = {
  policy_version: "Policies",
  document_version: "Evidence",
  decision: "Decisions",
  case_requirement: "Requirements",
  page_block: "Frozen pages",
  transcript_segment: "Transcripts",
  record: "Parties",
  case: "Cases",
  evidence: "Evidence items",
  comment: "Comments",
  case_history: "History",
  context_item: "Connected",
};
