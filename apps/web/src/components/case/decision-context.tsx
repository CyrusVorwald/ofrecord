import type { CaseDetail } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2Icon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useState } from "react";
import { counted } from "@/lib/format";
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

/** A comment in a thread whose first comment in `resolved` stands resolved. */
const inResolved = (resolved: ReadonlySet<string>) => (c: Comment) =>
  resolved.has(c.id) || (c.parent_comment_id !== null && resolved.has(c.parent_comment_id));

/** Live comments in the order posted. */
const posted = (comments: Comment[]) =>
  comments
    .filter((c) => c.deleted_at === null)
    .sort((a, b) => byCodeUnit(a.created_at, b.created_at));

/**
 * The case's newest live comments, `LATEST` of them in the order posted, and how many are left out;
 * a resolved thread is settled, so its comments show here only behind its own line (CMP-6), with
 * them, `resolved`, and how many threads that is.
 */
function latestOf(comments: Comment[]) {
  const roots = new Set(comments.filter((c) => c.resolved_at).map((c) => c.id));
  const settled = inResolved(roots);
  const live = posted(comments.filter((c) => !settled(c)));
  return {
    latest: live.slice(-LATEST),
    more: Math.max(0, live.length - LATEST),
    resolved: posted(comments.filter(settled)),
    threads: roots.size,
  };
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
  const threads = comments?.threads ?? 0;
  if (!headline && latest.length === 0 && threads === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        latest.length === 0 && threads === 0 && headlineClassName,
      )}
    >
      {headline && <p className={cn("text-sm text-pretty", headlineClassName)}>{headline}</p>}
      {comments && latest.length > 0 && (
        <Suspense fallback={null}>
          <LatestComments
            comments={latest}
            more={comments.more > 0 ? history(`${comments.more} more in History`) : null}
          />
        </Suspense>
      )}
      {comments && threads > 0 && (
        <ResolvedThreads threads={threads} comments={comments.resolved} />
      )}
    </div>
  );
}

/**
 * The resolved threads above a decision, never left out in silence: "1 resolved thread", which
 * opens them in place, so the person deciding sees every question asked (review S7).
 */
function ResolvedThreads({ threads, comments }: { threads: number; comments: Comment[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <CollapsibleTrigger className="flex w-fit items-center gap-1.5 rounded-xs text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
        <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
        {counted(threads, "resolved thread")}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <Suspense fallback={null}>
            <LatestComments comments={comments} more={null} />
          </Suspense>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
