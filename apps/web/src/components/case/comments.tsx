import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ComponentProps, lazy, type ReactNode, Suspense } from "react";
import { useStoredRows } from "@/lib/replica";
import { scopeOf } from "@/lib/store";
import { type Comment, commentList, threadResolutionList } from "@/lib/tables";

const none: Comment[] = [];

import type { CommentFeed as Feed } from "./comment-feed";

// The feed's rows and markdown load with the feed, so a page that shows none carries neither.
const CommentFeed = lazy(() => import("./comment-feed").then((m) => ({ default: m.CommentFeed })));

/**
 * A subject's comments in the feed, a case's or a record's, as of an instant when given; with no
 * history, once read. `foot` is drawn under the feed once its comments' read has settled, read,
 * refused, or waiting for a connection, so nothing the feed adds above it moves it under the
 * reader, and offline it still shows.
 */
export function Comments({
  asOf,
  foot,
  ...feed
}: Omit<
  ComponentProps<typeof Feed>,
  "comments" | "commentsError" | "readThrough" | "resolutions"
> & {
  asOf?: string | undefined;
  foot?: ReactNode;
}) {
  const comments = useQuery(commentList(feed.place.subject, asOf));
  // The comments now are the store's, so one posted or changed elsewhere shows at once.
  const rows = useStoredRows("comment", comments.data?.items ?? none, {
    scope: scopeOf("comment", feed.place.subject),
    past: asOf !== undefined,
  }).rows;
  // Each resolve and reopen, told in the History in its place (final review CMP-6), read again as
  // a thread's standing in the store changes.
  const standing = rows
    .filter((c) => c.parent_comment_id === null)
    .map((c) => c.resolved_at ?? "")
    .join(",");
  const resolutions = useQuery({
    ...threadResolutionList(feed.place.subject, standing, asOf),
    enabled: feed.history !== undefined,
    placeholderData: keepPreviousData,
  }).data?.items;
  const loading = <FeedLoading what={feed.history ? "history" : "comments"} />;
  if (!feed.history && !comments.data && !comments.error) return loading;
  return (
    <Suspense fallback={loading}>
      <CommentFeed
        {...feed}
        comments={rows}
        readThrough={comments.data?.read_through}
        resolutions={resolutions}
        commentsError={comments.error}
      />
      {(comments.data || comments.error || comments.isPaused) && foot}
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
