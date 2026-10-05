import type { HistoryEntryPublic } from "@ofrecord/schemas";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import type { Page } from "@/lib/collections";
import { useMayComment } from "@/lib/comments";
import { focusShown } from "@/lib/focus";
import { formatDateTime } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { firstNew, later, useMarkRead } from "@/lib/read-marker";
import { mayRun, moderates, useSession } from "@/lib/session";
import { type Comment, commentList, commentVersions, useActorNames } from "@/lib/tables";
import { timeline } from "@/lib/timeline";
import { useWrite } from "@/lib/writes";
import { CommentBody } from "./comment-body";
import {
  CommentComposer,
  CommentEditField,
  type CommentPlace,
  prefetchEditor,
} from "./comment-composer";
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

const newRule = (
  <p className="border-t border-primary pt-1.5 text-xs font-medium text-primary">New</p>
);

const noHistory: HistoryPages = {
  entries: [],
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: () => {},
};

/**
 * The comments on a case or a record (docs/client-architecture.md, Comments), a case's between its
 * history's entries, then the new comment's field, which a `readOnly` feed leaves out with every
 * action that changes a comment.
 */
export function CommentFeed({
  place,
  history = noHistory,
  rationales,
  comments,
  readThrough,
  commentsError,
  more,
  readOnly = false,
}: {
  place: CommentPlace;
  history?: HistoryPages;
  /** A case's decisions' reasons, which their entries show. */
  rationales?: ReadonlyMap<string, string | null>;
  comments: Comment[];
  /** How far the reader has read the comments; undefined until they are read. */
  readThrough?: string | null | undefined;
  commentsError: Error | null;
  /** Reads the next page of history. */
  more?: ReactNode;
  readOnly?: boolean;
}) {
  const mayComment = useMayComment(place.projectId) && !readOnly;
  useEffect(() => {
    if (mayComment) prefetchEditor();
  }, [mayComment]);
  const [replying, setReplying] = useState<string | null>(null);
  // The comment being changed in place, one at a time.
  const [editing, setEditing] = useState<string | null>(null);
  const { actor } = useSession();
  /** ArrowUp in an empty field edits the reader's newest live comment among `here` (Slack). */
  const editLast = (here: Comment[]) => () => {
    const last = here.findLast(
      (c) => c.author_actor_id === actor.id && !c.pending && c.body !== null,
    );
    if (!last || !mayComment) return false;
    setEditing(last.id);
    return true;
  };
  // Each copy is said, the same words again included.
  const [copies, setCopies] = useState(0);
  const anchor = useCommentAnchor(comments, history);
  const items = timeline(history.entries, comments, !history.hasNextPage, anchor.revealed);
  const row = (comment: Comment, onReply?: () => void) => (
    <CommentRow
      key={comment.id}
      place={place}
      comment={comment}
      mayComment={mayComment}
      highlighted={anchor.highlighted === comment.id}
      editing={editing === comment.id}
      onEdit={() => setEditing(comment.id)}
      onEditEnd={() => setEditing(null)}
      onCopied={() => setCopies((n) => n + 1)}
      {...(onReply ? { onReply } : {})}
    />
  );
  const topLevel = items.flatMap((item) => (item.kind === "entry" ? [] : [item.comment]));
  const shown = items.flatMap((item) =>
    item.kind === "entry" ? [] : [item.comment, ...item.replies],
  );
  useMarkRead(
    place.projectId,
    "case_id" in place.subject ? place.subject.case_id : undefined,
    shown
      .filter((c) => !c.pending && c.author_actor_id !== actor.id)
      .reduce<string | undefined>((a, c) => (later(c.created_at, a) ? c.created_at : a), undefined),
    readThrough,
  );
  // The marker as the feed first read it, so the "New" rule stays where it was for the visit.
  const [since, setSince] = useState(readThrough);
  if (since === undefined && readThrough !== undefined) setSince(readThrough);
  const fresh = firstNew(shown, actor.id, since);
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
                (item.entry.decision_id && rationales?.get(item.entry.decision_id))
              }
            />
          ) : (
            <li key={item.comment.id} className="flex flex-col gap-3 py-3">
              {fresh === item.comment.id && newRule}
              {row(
                item.comment,
                mayComment && !item.comment.pending
                  ? () => setReplying(item.comment.id)
                  : undefined,
              )}
              {(item.replies.length > 0 || replying === item.comment.id) && (
                <div className="ml-6 flex flex-col gap-3 border-l pl-4">
                  {item.replies.map((reply) => (
                    <Fragment key={reply.id}>
                      {fresh === reply.id && newRule}
                      {row(reply)}
                    </Fragment>
                  ))}
                  {mayComment && (
                    <CommentComposer
                      key={`${item.comment.id}-${replying === item.comment.id}`}
                      place={place}
                      parentId={item.comment.id}
                      standing={replying !== item.comment.id}
                      onEditLast={editLast([item.comment, ...item.replies])}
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
        <div className={items.length ? "border-t pt-4" : undefined}>
          <CommentComposer place={place} onEditLast={editLast(topLevel)} />
        </div>
      )}
      <div role="status" className="sr-only">
        {comments.some((c) => c.saving) && <p>Saving</p>}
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
 * One comment: who and when, a link to it, whether it was edited, then its body, or that it was
 * deleted and by whom when not its author. Its actions: Reply on a thread's first comment, Edit for
 * its author, Copy link, and Delete for its author or whoever manages the project, confirmed in
 * place. Edited, it opens its earlier bodies.
 */
function CommentRow({
  place,
  comment,
  mayComment,
  highlighted,
  editing,
  onEdit,
  onEditEnd,
  onReply,
  onCopied,
}: {
  place: CommentPlace;
  comment: Comment;
  mayComment: boolean;
  highlighted: boolean;
  editing: boolean;
  onEdit: () => void;
  onEditEnd: () => void;
  onReply?: () => void;
  onCopied: () => void;
}) {
  const session = useSession();
  const nameOf = useActorNames();
  const online = useOnline();
  const { projectId } = place;
  const own = comment.author_actor_id === session.actor.id;
  const live = !comment.pending && !comment.saving && comment.deleted_at === null;
  const deletable =
    live &&
    mayComment &&
    mayRun(session, "delete-comment", projectId) &&
    (own || moderates(session, projectId));
  const editable = live && own && mayComment && mayRun(session, "update-comment", projectId);
  const editedAt = comment.body === null ? null : comment.edited_at;
  const [confirming, setConfirming] = useState(false);
  const [history, setHistory] = useState(false);
  const remove = useWrite("delete-comment", {
    invalidates: [commentList(place.subject).queryKey],
  });
  const waiting = waitingLabel(comment, online);
  const name = nameOf(comment.author_actor_id) ?? "Unknown";
  const focusRow = () => focusShown(document.getElementById(rowId(comment.id)));
  const copy = async () => {
    const url = new URL(window.location.href);
    if ("case_id" in place.subject) url.searchParams.set("tab", "history");
    url.hash = rowId(comment.id);
    await navigator.clipboard.writeText(url.toString());
    onCopied();
  };
  const endEdit = () => {
    onEditEnd();
    focusRow();
  };
  return (
    <Collapsible
      open={history}
      onOpenChange={setHistory}
      render={
        <article
          id={rowId(comment.id)}
          tabIndex={-1}
          aria-label={`Comment by ${name}`}
          className={cn(
            "group/comment -mx-2 flex flex-col gap-1 rounded-md px-2 py-1 outline-none transition-colors duration-1000 focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
            { "bg-muted": highlighted },
          )}
        />
      }
    >
      <div className="flex min-h-7 items-center gap-x-2 text-sm">
        <span className="min-w-0 truncate font-medium">
          <ActorName id={comment.author_actor_id} />
        </span>
        {waiting && <span className="shrink-0 text-xs text-muted-foreground">{waiting}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-x-2 max-md:-my-2">
          <a
            href={`#${rowId(comment.id)}`}
            className="rounded-xs text-xs text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 max-md:inline-flex max-md:min-h-11 max-md:items-center"
          >
            <time dateTime={comment.created_at}>{formatDateTime(comment.created_at)}</time>
          </a>
          {editedAt && (
            <DisclosureTrigger title={formatDateTime(editedAt)}>Edited</DisclosureTrigger>
          )}
        </span>
        {live && (
          <CommentActions
            name={name}
            hidden={editing}
            actions={[
              ...(onReply ? [{ label: "Reply", run: onReply, opens: true }] : []),
              ...(editable ? [{ label: "Edit", run: onEdit, opens: true }] : []),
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
      <CommentContent
        place={place}
        comment={comment}
        editing={editing}
        onEdit={onEdit}
        onEditEnd={endEdit}
      />
      {editedAt && (
        <CollapsibleContent>
          {history && <EarlierBodies place={place} comment={comment} />}
        </CollapsibleContent>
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
    </Collapsible>
  );
}

function waitingLabel(comment: Comment, online: boolean): string | null {
  if (!comment.pending && !comment.saving) return null;
  if (!online) return "Waiting for a connection";
  return comment.saving ? "Saving" : "Sending";
}

/**
 * A comment's body, that it was deleted, or the field that changes it in place. A save shows at
 * once, marked "Saving"; a refused one opens the field again with what was sent and the reason.
 */
function CommentContent({
  place,
  comment,
  editing,
  onEdit,
  onEditEnd,
}: {
  place: CommentPlace;
  comment: Comment;
  editing: boolean;
  onEdit: () => void;
  onEditEnd: () => void;
}) {
  const { actor } = useSession();
  const save = useSave(commentList(place.subject).queryKey);
  // What a refused save sent, which the field opens with again beside the reason.
  const [refused, setRefused] = useState<string>();
  if (comment.body !== null && !editing)
    return (
      <div className={cn((comment.pending || comment.saving) && "text-muted-foreground")}>
        <CommentBody body={comment.body} readerId={actor.id} />
      </div>
    );
  // Deleted elsewhere while it was saved, it keeps what was typed and why, above the note.
  const deleted = comment.body === null && <DeletedNote comment={comment} />;
  if (deleted && (refused === undefined || !editing)) return deleted;
  return (
    <>
      <CommentEditField
        place={place}
        edit={{
          comment,
          text: refused,
          error: refused === undefined ? null : save.error,
          onSave: (body) => {
            setRefused(undefined);
            onEditEnd();
            save.mutate(
              { comment_id: comment.id, body },
              {
                onError: () => {
                  setRefused(body);
                  onEdit();
                },
              },
            );
          },
        }}
        onClose={() => {
          setRefused(undefined);
          save.reset();
          onEditEnd();
        }}
      />
      {deleted}
    </>
  );
}

/** Saving a comment's new body, shown at once in place and marked "Saving" until it is read again. */
function useSave(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  return useWrite("update-comment", {
    invalidates: [queryKey],
    onMutate: async ({ comment_id, body }) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<Page<Comment>>(
        queryKey,
        (page) =>
          page && {
            ...page,
            items: page.items.map((c) =>
              c.id === comment_id ? { ...c, body, saving: true as const } : c,
            ),
          },
      );
    },
  });
}

/** A comment's earlier bodies, newest first, each with when it was written, read when opened. */
function EarlierBodies({ place, comment }: { place: CommentPlace; comment: Comment }) {
  const { actor } = useSession();
  const versions = useQuery(commentVersions(place.subject, comment.id));
  // The newest is the body the row shows.
  const earlier = versions.data?.items.slice(1) ?? [];
  if (versions.error) return <ErrorMessage error={versions.error} />;
  return (
    <ol aria-label="Earlier versions" className="mt-1 flex flex-col gap-3 border-l pl-3">
      {earlier.map((v) => (
        <li key={v.id} className="flex flex-col gap-1 text-muted-foreground">
          <time dateTime={v.created_at} className="text-xs">
            {formatDateTime(v.created_at)}
          </time>
          <CommentBody body={v.body} readerId={actor.id} />
        </li>
      ))}
    </ol>
  );
}

/**
 * A comment's actions behind one control, kept in its place but hidden while the comment is edited.
 * One that `opens` something in the row keeps focus there, not on the control; a destructive one
 * comes last, after a separator.
 */
function CommentActions({
  name,
  hidden,
  actions,
}: {
  name: string;
  hidden: boolean;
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
            className={cn("max-md:-my-2", onRow, hidden && "invisible")}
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
