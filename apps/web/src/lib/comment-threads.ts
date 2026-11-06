import type { EvidenceItem } from "@ofrecord/schemas";
import { citationsIn } from "@ofrecord/schemas/page-text";
import { counted } from "./format";

/**
 * Whether a comment cites a document version, or an evidence item, the case has since moved past
 * (wave 7, CMP-6), as GitHub marks a review comment on a changed line "Outdated": the sentence its
 * mark's tooltip says, from the engine's own "replaced" sentence where the item has one, else null.
 * Read from the case's evidence the page already holds; a version the case does not hold is left
 * as it is, since nothing says it moved on.
 */
export function earlierVersionOf(
  body: string | null,
  evidence: readonly EvidenceItem[],
): string | null {
  if (!body) return null;
  for (const cited of citationsIn(body)) {
    const item =
      cited.target_kind === "evidence"
        ? evidence.find((e) => e.id === cited.target_id)
        : cited.target_kind === "document_version"
          ? evidence.find((e) => e.document_version_id === cited.target_id)
          : undefined;
    if (!item) continue;
    const moved =
      item.superseded_by_evidence_id !== null ||
      (item.current_version_id !== null && item.current_version_id !== item.document_version_id);
    if (!moved) continue;
    return (
      item.superseded_sentence ??
      `A newer version of ${item.document_name ?? "this document"} is current.`
    );
  }
  return null;
}

/**
 * A resolved thread folded to one line, as Linear's "2 resolved comments from cyrus": who resolved
 * it and how many comments it holds, "Resolved by Ada Approver · 3 comments".
 */
export const resolvedLine = (resolver: string, comments: number): string =>
  `Resolved by ${resolver} · ${counted(comments, "comment")}`;
