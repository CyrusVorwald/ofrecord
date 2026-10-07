import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, lazy, Suspense } from "react";
import { commentList } from "@/lib/tables";
import type { CommentFeed as Feed } from "./comment-feed";

// The feed's rows and markdown load with the feed, so a page that shows none carries neither.
const CommentFeed = lazy(() => import("./comment-feed").then((m) => ({ default: m.CommentFeed })));

/**
 * A subject's comments in the feed, a case's or a record's, as of an instant when given; with no
 * history, once read.
 */
export function Comments({
  asOf,
  ...feed
}: Omit<ComponentProps<typeof Feed>, "comments" | "commentsError" | "readThrough"> & {
  asOf?: string | undefined;
}) {
  const comments = useQuery(commentList(feed.place.subject, asOf));
  const loading = <FeedLoading what={feed.history ? "history" : "comments"} />;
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

/** The feed's outline while its rows are read. */
export function FeedLoading({ what = "history" }: { what?: string }) {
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
