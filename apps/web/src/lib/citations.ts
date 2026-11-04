import type { CiteTarget, ReferenceTargetKind } from "@ofrecord/schemas";
import { ApiError } from "@/lib/api";

/**
 * What a cited thing is, in the words every surface uses for it: one, on a source line or a chip,
 * and many, as the picker groups them. The one table for Ask, the brief, pages, and search.
 */
export const citationKinds: Record<ReferenceTargetKind, { one: string; many: string }> = {
  policy_version: { one: "Policy version", many: "Policies" },
  document_version: { one: "Evidence version", many: "Evidence" },
  decision: { one: "Decision", many: "Decisions" },
  case_requirement: { one: "Step", many: "Steps" },
  page_block: { one: "Frozen page", many: "Frozen pages" },
  transcript_segment: { one: "Transcript", many: "Transcripts" },
  record: { one: "Record", many: "Parties" },
  case: { one: "Case", many: "Cases" },
  evidence: { one: "Evidence", many: "Evidence items" },
  comment: { one: "Comment", many: "Comments" },
  case_history: { one: "History entry", many: "History" },
  context_item: { one: "Connected", many: "Connected" },
};

/** The target a written citation names (a reason's, a comment's), as the server resolves one. */
export type WrittenTarget = Pick<CiteTarget, "target_kind" | "target_id">;

/**
 * Whether a click on a citation's link is the app's to follow in place: a plain primary click.
 * One with a modifier, or another button, is the browser's (a new tab, a new window).
 */
export const followsInPlace = (e: {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * Whether a failed read of a cited thing means it is unavailable: gone, or no longer the reader's
 * to read, which the server answers as not found or not permitted. Any other failure, a lost
 * connection or a server fault, says so instead (docs/client/pages.md, Pages and references).
 */
export const sourceUnavailable = (error: unknown) =>
  error instanceof ApiError && (error.code === "not_found" || error.code === "not_permitted");
