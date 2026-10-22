import type { CaseDetail } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense } from "react";
import { useStoredRows } from "@/lib/replica";
import { scopeOf } from "@/lib/store";
import { type Comment, commentList } from "@/lib/tables";

// A comment's markdown loads with the comments, so a case without any carries none of it.
const LatestComments = lazy(() =>
  import("./latest-comments").then((m) => ({ default: m.LatestComments })),
);

/** How many of the case's newest comments show above the decision. */
const LATEST = 2;

const none: Comment[] = [];

/**
 * The case's newest live comments, `LATEST` of them in the order posted, and how many are left out;
 * a resolved thread is settled, so neither its comments nor its replies show here (CMP-6).
 */
function latestOf(comments: Comment[]) {
  const resolved = new Set(comments.filter((c) => c.resolved_at).map((c) => c.id));
  const live = comments
    .filter(
      (c) =>
        c.deleted_at === null &&
        !resolved.has(c.id) &&
        !(c.parent_comment_id && resolved.has(c.parent_comment_id)),
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { latest: live.slice(-LATEST), more: Math.max(0, live.length - LATEST) };
}

/**
 * What stands just above the decision, as Linear's issue shows its latest activity: whom the case
 * waits on, in the engine's headline, while it waits on someone for another requirement too, and
 * its newest comments, with how many more there are as a
 * way to History, where the rest are. `headlineClassName` hides the headline at widths where the
 * page already shows it, so it is said once; `history` is the link to History, worded `label`.
 */
export function DecisionContext({
  detail,
  requirementId,
  history,
  headlineClassName,
}: {
  detail: CaseDetail;
  /** The requirement open, whose own explanation says when it alone waits. */
  requirementId: string;
  history: (label: string) => ReactNode;
  headlineClassName?: string;
}) {
  const subject = { case_id: detail.case.id };
  const listed = useQuery(commentList(subject));
  // The store's rows, so a comment changed, deleted, or resolved elsewhere shows here at once, as
  // in the feed (quality web.md, decision-context.tsx:42).
  const rows = useStoredRows("comment", listed.data?.items ?? none, {
    scope: scopeOf("comment", subject),
  }).rows;
  const comments = listed.data ? latestOf(rows) : undefined;
  const { requirements } = detail.evaluation;
  // The headline says more than the requirement's own explanation only while the case waits on
  // someone for another requirement too.
  const others = requirements.some((r) => r.id !== requirementId && r.waitingOn.length > 0);
  const headline = others ? detail.evaluation.headline : null;
  const latest = comments?.latest ?? [];
  if (!headline && latest.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-3", latest.length === 0 && headlineClassName)}>
      {headline && <p className={cn("text-sm text-pretty", headlineClassName)}>{headline}</p>}
      {comments && latest.length > 0 && (
        <Suspense fallback={null}>
          <LatestComments
            comments={latest}
            more={comments.more > 0 ? history(`${comments.more} more in History`) : null}
          />
        </Suspense>
      )}
    </div>
  );
}
