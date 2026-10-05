import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { ErrorMessage } from "@/components/error-message";
import { commentList, history } from "@/lib/tables";

// The feed's rows and markdown load with the tab, so the case page carries neither.
const CommentFeed = lazy(() => import("./comment-feed").then((m) => ({ default: m.CommentFeed })));

/**
 * The case's history and its comments, one story in time order (docs/client-architecture.md,
 * Comments): every command applied, each in the engine's sentence with its ids folded away, and
 * what people said. The entries show without the comments while those are read; a read that fails
 * says so here and leaves the rest of the case.
 */
export function HistoryList({ detail }: { detail: CaseDetail }) {
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
    history.infiniteListOptions({
      project_id: detail.case.project_id,
      case_id: detail.case.id,
      limit: 25,
    }),
  );
  const comments = useQuery(commentList(detail.case.id));
  if (!data) return error ? <ErrorMessage error={error} /> : <Loading />;
  return (
    <Suspense fallback={<Loading />}>
      <CommentFeed
        detail={detail}
        history={{
          entries: data.pages.flatMap((page) => page.items),
          hasNextPage,
          isFetchingNextPage,
          fetchNextPage,
        }}
        comments={comments.data?.items ?? []}
        readThrough={comments.data?.read_through}
        commentsError={comments.error}
        more={
          hasNextPage && (
            <Button
              variant="outline"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage || undefined}
              touch
              className="w-fit"
            >
              {isFetchingNextPage ? "Loading" : "Show more"}
            </Button>
          )
        }
      />
    </Suspense>
  );
}

function Loading() {
  return (
    <div aria-busy="true" className="flex flex-col divide-y">
      <span className="sr-only">Loading the history</span>
      {[0, 1, 2].map((n) => (
        <div key={n} className="flex flex-col gap-2 py-2.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-20" />
        </div>
      ))}
    </div>
  );
}
