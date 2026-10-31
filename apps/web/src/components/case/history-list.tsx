import type { CaseDetail } from "@ofrecord/schemas";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ErrorMessage } from "@/components/error-message";
import { ShowMore } from "@/components/show-more";
import { history, packageList } from "@/lib/tables";
import { AuditPackages } from "./audit-packages";
import { Comments, FeedLoading } from "./comments";

/**
 * The case's history and its comments, one story in time order (docs/client-architecture.md,
 * Comments): every command applied, each in the engine's sentence with its ids behind its menu, a
 * person's run folded under its first, and what people said; then, at its foot, the audit package. The entries show without the comments while those are read; a read that fails,
 * the first or a later page, says so here and leaves the rest of the case.
 */
export function HistoryList({ detail }: { detail: CaseDetail }) {
  const query = useInfiniteQuery(
    history.infiniteListOptions({
      project_id: detail.case.project_id,
      case_id: detail.case.id,
      limit: 25,
    }),
  );
  // The audit packages are read beside the history and the comments, not once the section is
  // drawn at their foot, so it waits on one round trip, not two.
  useQuery(packageList(detail.case.project_id, detail.case.id));
  const { data, error } = query;
  if (!data) return error ? <ErrorMessage error={error} /> : <FeedLoading />;
  return (
    <Comments
      place={{ subject: { case_id: detail.case.id }, projectId: detail.case.project_id }}
      rationales={new Map(detail.decisions.map((d) => [d.id, d.rationale]))}
      history={{ ...query, entries: data.pages.flatMap((page) => page.items) }}
      more={<ShowMore pages={query} />}
      // At the foot, once the story it seals has read, its comments too, so it never moves
      // under the reader, nor out of view once the palette's Audit package focused it.
      foot={<AuditPackages detail={detail} />}
    />
  );
}
