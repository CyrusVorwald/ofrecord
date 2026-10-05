import type { CaseDetail } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type ComponentProps, lazy, Suspense } from "react";
import { ErrorMessage } from "@/components/error-message";
import { ShowMore } from "@/components/show-more";
import { commentList, history } from "@/lib/tables";
import type { CommentFeed as Feed } from "./comment-feed";

// The feed's rows and markdown load with the tab, so the case page carries neither.
const CommentFeed = lazy(() => import("./comment-feed").then((m) => ({ default: m.CommentFeed })));

/**
 * The case's history and its comments, one story in time order (docs/client-architecture.md,
 * Comments): every command applied, each in the engine's sentence with its ids folded away, and
 * what people said. The entries show without the comments while those are read; a read that fails,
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
  const { data, error } = query;
  if (!data) return error ? <ErrorMessage error={error} /> : <Loading />;
  return (
    <Comments
      place={{ subject: { case_id: detail.case.id }, projectId: detail.case.project_id }}
      rationales={new Map(detail.decisions.map((d) => [d.id, d.rationale]))}
      history={{ ...query, entries: data.pages.flatMap((page) => page.items) }}
      more={<ShowMore pages={query} />}
    />
  );
}

/** A subject's comments in the feed, as of an instant when given; with no history, once read. */
export function Comments({
  asOf,
  ...feed
}: Omit<ComponentProps<typeof Feed>, "comments" | "commentsError" | "readThrough"> & {
  asOf?: string | undefined;
}) {
  const comments = useQuery(commentList(feed.place.subject, asOf));
  const loading = <Loading what={feed.history ? "history" : "comments"} />;
  if (!feed.history && !comments.data && !comments.error) return loading;
  return (
    <Suspense fallback={loading}>
      <CommentFeed
        {...feed}
        comments={comments.data?.items ?? []}
        readThrough={comments.data?.read_through}
        commentsError={comments.error}
      />
    </Suspense>
  );
}

function Loading({ what = "history" }: { what?: string }) {
  return (
    <div aria-busy="true" className="flex flex-col divide-y">
      <span className="sr-only">Loading the {what}</span>
      {[0, 1, 2].map((n) => (
        <div key={n} className="flex flex-col gap-2 py-2.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-20" />
        </div>
      ))}
    </div>
  );
}
