import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useLocation } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import type { CaseSearch } from "@/lib/case";
import { useMayComment } from "@/lib/comments";
import { focusShown } from "@/lib/focus";
import { formatDateTime } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { mayRun, moderates, useSession } from "@/lib/session";
import { type Comment, commentList, useActorNames } from "@/lib/tables";
import { timeline } from "@/lib/timeline";
import { useWrite } from "@/lib/writes";
import { CommentBody } from "./comment-body";
import { CommentComposer, prefetchEditor } from "./comment-composer";
import { HistoryRow } from "./history-row";

/** The history as read so far, page by page. */
export interface HistoryPages {
  entries: HistoryEntryPublic[];
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => unknown;
}

/** How many more pages of history a linked comment is looked for in before it shows anyway. */
const ANCHOR_PAGES = 4;
const rowId = (id: string) => `comment-${id}`;

/** The History feed (docs/client-architecture.md, Comments), then the new comment's field. */
export function CommentFeed({
  detail,
  history,
  comments,
  commentsError,
  more,
}: {
  detail: CaseDetail;
  history: HistoryPages;
  comments: Comment[];
  commentsError: Error | null;
  /** Reads the next page of history. */
  more: ReactNode;
}) {
  const mayComment = useMayComment(detail.case.project_id);
  useEffect(() => {
    if (mayComment) prefetchEditor();
  }, [mayComment]);
  const [replying, setReplying] = useState<string | null>(null);
  // Each copy is said, the same words again included.
  const [copies, setCopies] = useState(0);
  const anchor = useCommentAnchor(comments, history);
  const rationales = new Map(detail.decisions.map((d) => [d.id, d.rationale]));
  const items = timeline(history.entries, comments, !history.hasNextPage, anchor.revealed);
  const row = (comment: Comment, onReply?: () => void) => (
    <CommentRow
      key={comment.id}
      detail={detail}
      comment={comment}
      mayComment={mayComment}
      highlighted={anchor.highlighted === comment.id}
      onCopied={() => setCopies((n) => n + 1)}
      {...(onReply ? { onReply } : {})}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col divide-y">
        {items.map((item) =>
          item.kind === "entry" ? (
            <HistoryRow
              key={item.entry.id}
              entry={item.entry}
              reason={
                item.entry.reason ??
                (item.entry.decision_id && rationales.get(item.entry.decision_id))
              }
            />
          ) : (
            <li key={item.comment.id} className="flex flex-col gap-3 py-3">
              {row(
                item.comment,
                mayComment && !item.comment.pending
                  ? () => setReplying(item.comment.id)
                  : undefined,
              )}
              {(item.replies.length > 0 || replying === item.comment.id) && (
                <div className="ml-6 flex flex-col gap-3 border-l pl-4">
                  {item.replies.map((reply) => row(reply))}
                  {mayComment && (
                    <CommentComposer
                      key={`${item.comment.id}-${replying === item.comment.id}`}
                      detail={detail}
                      parentId={item.comment.id}
                      standing={replying !== item.comment.id}
                      {...(replying === item.comment.id
                        ? {
                            onClose: () => {
                              setReplying(null);
                              focusShown(document.getElementById(rowId(item.comment.id)));
                            },
                          }
                        : {})}
                    />
                  )}
                </div>
              )}
            </li>
          ),
        )}
      </ol>
      {more}
      {commentsError && <ErrorMessage error={commentsError} />}
      {mayComment && (
        <div className="border-t pt-4">
          <CommentComposer detail={detail} />
        </div>
      )}
      <div role="status" className="sr-only">
        {copies > 0 && <p key={copies}>Link copied</p>}
      </div>
    </div>
  );
}

/** A comment linked by `#comment-{id}` (docs/client-architecture.md, Comments). */
function useCommentAnchor(comments: Comment[], history: HistoryPages) {
  const hash = useLocation({ select: (location) => location.hash });
  const id = hash.startsWith("comment-") ? hash.slice("comment-".length) : undefined;
  const [pages, setPages] = useState(0);
  const [highlighted, setHighlighted] = useState<string>();
  const done = useRef<string>(undefined);
  const parent = new Map(comments.map((c) => [c.id, c.parent_comment_id]));
  let thread = id && parent.has(id) ? id : undefined;
  while (thread && parent.get(thread)) thread = parent.get(thread) ?? undefined;
  const giveUp = pages >= ANCHOR_PAGES || !history.hasNextPage;
  useEffect(() => {
    if (!id || !thread || done.current === id) return;
    const element = document.getElementById(rowId(id));
    if (!element) {
      if (!giveUp && !history.isFetchingNextPage) {
        setPages((n) => n + 1);
        history.fetchNextPage();
      }
      return;
    }
    done.current = id;
    element.scrollIntoView({ block: "center" });
    element.focus({ preventScroll: true });
    setHighlighted(id);
    const fade = setTimeout(() => setHighlighted(undefined), 2_000);
    return () => clearTimeout(fade);
  });
  return { revealed: giveUp ? thread : undefined, highlighted };
}

/** From 768 px a row's actions show while it is hovered or holds focus, or while its menu is open. */
const onRow =
  "md:opacity-0 md:group-hover/comment:opacity-100 md:group-focus-within/comment:opacity-100 md:aria-expanded:opacity-100";

/**
 * One comment: who and when, a link to it, then its body, or that it was deleted and by whom when
 * not its author. Its actions: Reply on a thread's first comment, Copy link, and Delete for its
 * author or whoever manages the project, confirmed in place.
 */
function CommentRow({
  detail,
  comment,
  mayComment,
  highlighted,
  onReply,
  onCopied,
}: {
  detail: CaseDetail;
  comment: Comment;
  mayComment: boolean;
  highlighted: boolean;
  onReply?: () => void;
  onCopied: () => void;
}) {
  const session = useSession();
  const nameOf = useActorNames();
  const online = useOnline();
  const projectId = detail.case.project_id;
  const own = comment.author_actor_id === session.actor.id;
  const live = !comment.pending && comment.deleted_at === null;
  const deletable =
    live &&
    mayComment &&
    mayRun(session, "delete-comment", projectId) &&
    (own || moderates(session, projectId));
  const [confirming, setConfirming] = useState(false);
  const remove = useWrite("delete-comment", {
    invalidates: [commentList(detail.case.id).queryKey],
  });
  const name = nameOf(comment.author_actor_id) ?? "Unknown";
  const focusRow = () => focusShown(document.getElementById(rowId(comment.id)));
  const copy = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", "history");
    url.hash = rowId(comment.id);
    await navigator.clipboard.writeText(url.toString());
    onCopied();
  };
  return (
    <article
      id={rowId(comment.id)}
      tabIndex={-1}
      aria-label={`Comment by ${name}`}
      className={cn(
        "group/comment -mx-2 flex flex-col gap-1 rounded-md px-2 py-1 outline-none transition-colors duration-1000 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
        highlighted && "bg-muted",
      )}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-sm">
        <span className="font-medium whitespace-nowrap">
          <ActorName id={comment.author_actor_id} />
        </span>
        {comment.pending && (
          <span className="text-xs text-muted-foreground">
            {online ? "Sending" : "Waiting for a connection"}
          </span>
        )}
        <Link
          to="."
          search={(prev: CaseSearch) => ({ ...prev, tab: "history" as const })}
          hash={rowId(comment.id)}
          className="ml-auto rounded-xs text-xs text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 max-md:-my-2 max-md:inline-flex max-md:min-h-11 max-md:items-center"
        >
          <time dateTime={comment.created_at}>{formatDateTime(comment.created_at)}</time>
        </Link>
        {live && (
          <CommentActions
            name={name}
            actions={[
              ...(onReply ? [{ label: "Reply", run: onReply, opens: true }] : []),
              { label: "Copy link", run: () => void copy() },
              ...(deletable
                ? [
                    {
                      label: "Delete",
                      run: () => setConfirming(true),
                      opens: true,
                      destructive: true,
                    },
                  ]
                : []),
            ]}
          />
        )}
      </div>
      {comment.body === null ? (
        <DeletedNote comment={comment} />
      ) : (
        <div className={cn(comment.pending && "text-muted-foreground")}>
          <CommentBody body={comment.body} readerId={session.actor.id} />
        </div>
      )}
      {confirming && (
        <InlineConfirm
          text={operations["delete-comment"].confirmation}
          action="Delete"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() =>
            remove.mutate(
              { comment_id: comment.id },
              {
                onSuccess: () => {
                  setConfirming(false);
                  focusRow();
                },
              },
            )
          }
          onCancel={() => {
            setConfirming(false);
            remove.reset();
            focusRow();
          }}
        />
      )}
    </article>
  );
}

/**
 * A comment's actions behind one control. One that `opens` something in the row keeps focus there,
 * not on the control; a destructive one comes last, after a separator.
 */
function CommentActions({
  name,
  actions,
}: {
  name: string;
  actions: { label: string; run: () => void; opens?: boolean; destructive?: boolean }[];
}) {
  const opening = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open: boolean) => {
        if (open) opening.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={`Actions for the comment by ${name}`}
            className={cn("max-md:-my-2", onRow)}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36" finalFocus={() => !opening.current}>
        {actions.map((action) => (
          <Fragment key={action.label}>
            {action.destructive && <DropdownMenuSeparator />}
            <DropdownMenuItem
              variant={action.destructive ? "destructive" : "default"}
              className="max-md:min-h-11"
              onClick={() => {
                opening.current = action.opens === true;
                action.run();
              }}
            >
              {action.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A deleted comment's place: "Deleted", or who deleted it when that was not its author. */
function DeletedNote({ comment }: { comment: Comment }) {
  const by = comment.deleted_by_actor_id;
  return (
    <p className="text-sm text-muted-foreground">
      {by && by !== comment.author_actor_id ? (
        <>
          Deleted by <ActorName id={by} />
        </>
      ) : (
        "Deleted"
      )}
    </p>
  );
}
