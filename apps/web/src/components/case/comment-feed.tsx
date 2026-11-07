import type { HistoryEntryPublic } from "@ofrecord/schemas";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { CheckCircle2Icon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ActorName } from "@/components/actor-name";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { RelativeTime, TimeTip } from "@/components/list-rows";
import { caseOptions } from "@/lib/case";
import { earlierVersionOf, resolvedLine } from "@/lib/comment-threads";
import { useMayComment } from "@/lib/comments";
import { copyLink } from "@/lib/copy-link";
import { focusShown } from "@/lib/focus";
import { formatDateTime } from "@/lib/format";
import type { Key } from "@/lib/keys";
import { firstNew, later, useMarkRead } from "@/lib/read-marker";
import { mayRun, moderates, useSession } from "@/lib/session";
import { type Comment, commentList, commentVersions, useActorNames, whoActed } from "@/lib/tables";
import { type FeedItem, folded, type ThreadResolution, timeline } from "@/lib/timeline";
import { useHeldWrite, useWrite } from "@/lib/writes";
import { CommentBody } from "./comment-body";
import {
  CommentComposer,
  CommentEditField,
  type CommentPlace,
  prefetchEditor,
} from "./comment-composer";
import { HistoryRow, HistoryRun } from "./history-row";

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
 * The comments on a case or a record (docs/client/case-page.md, Comments), a case's between its
 * history's entries, then the new comment's field, which a `readOnly` feed leaves out with every
 * action that changes a comment.
 */
export function CommentFeed({
  place,
  history = noHistory,
  rationales,
  comments: listed,
  readThrough,
  commentsError,
  more,
  readOnly = false,
  outlined,
  seen = true,
  resolutions,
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
  /**
   * The comment a notice is about, as the Inbox's pane shows it: scrolled to once shown and kept
   * outlined in the accent, as Linear outlines the comment, without taking focus from the list.
   */
  outlined?: string | undefined;
  /** Whether the comments count as seen, which holds back their read mark until they do. */
  seen?: boolean;
  /** Each resolve and reopen of a thread, told in its place in a case's History (CMP-6). */
  resolutions?: readonly ThreadResolution[] | undefined;
}) {
  const mayComment = useMayComment(place.projectId) && !readOnly;
  const { actor } = useSession();
  const deletes = useDeleteComment(place);
  // The resolved threads the reader opened in place, as Linear's folded thread opens.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const open = (id: string, on: boolean) =>
    setOpened((was) => {
      const next = new Set(was);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const earlier = useEarlierVersions(place);
  // A delete held under its toast shows at once, as the server will show it, also where the store
  // does not hold the comment.
  const resolve = useResolveThread(place);
  const comments = listed.map((comment) =>
    resolve.shown(deletes.hiding(comment.id) ? deleted(comment, actor.id) : comment),
  );
  useEffect(() => {
    if (mayComment) prefetchEditor();
  }, [mayComment]);
  const [replying, setReplying] = useState<string | null>(null);
  // The comment being changed in place, one at a time.
  const [editing, setEditing] = useState<string | null>(null);
  /** ArrowUp in an empty field edits the reader's newest live comment among `here` (Slack). */
  const editLast = (here: Comment[]) => () => {
    const last = here.findLast(
      (c) => c.author_actor_id === actor.id && !c.pending && c.body !== null,
    );
    if (!last || !mayComment) return false;
    setEditing(last.id);
    return true;
  };
  const anchor = useCommentAnchor(comments, history);
  // A link to a comment in a resolved thread opens the thread, so the comment is there (review S5).
  const anchored = anchor.thread;
  useEffect(() => {
    if (anchored) setOpened((was) => (was.has(anchored) ? was : new Set(was).add(anchored)));
  }, [anchored]);
  const items = timeline(
    history.entries,
    comments,
    !history.hasNextPage,
    anchor.revealed,
    resolutions,
  );
  /** A resolved thread the reader has not opened, folded to its line. */
  const isFolded = (c: Comment) => c.resolved_at != null && !opened.has(c.id);
  const row = (comment: Comment, onReply?: () => void) => (
    <CommentRow
      key={comment.id}
      place={place}
      comment={comment}
      earlier={earlier(comment.body)}
      {...(mayComment && comment.parent_comment_id === null && !comment.pending
        ? { onResolve: (resolved: boolean) => resolve.send(comment, resolved) }
        : {})}
      mayComment={mayComment}
      highlighted={anchor.highlighted === comment.id}
      outlined={outlined === comment.id}
      editing={editing === comment.id}
      onEdit={() => setEditing(comment.id)}
      onEditEnd={() => setEditing(null)}
      onDelete={(title) => deletes.hold({ comment_id: comment.id }, title)}
      deleteError={deletes.error(comment.id) ?? resolve.error(comment.id)}
      {...(onReply ? { onReply } : {})}
    />
  );
  /** The reason an entry gives, or the reason its decision was given with. */
  const reasonOf = (entry: HistoryEntryPublic) =>
    entry.reason ?? (entry.decision_id ? rationales?.get(entry.decision_id) : undefined);
  const topLevel = items.flatMap((item) => (item.kind === "comment" ? [item.comment] : []));
  // Only what is drawn counts as read, so a reply inside a folded thread is never marked read
  // unseen, nor the "New" rule placed on it (review B1).
  const shown = items.flatMap((item) =>
    item.kind !== "comment" || isFolded(item.comment) ? [] : [item.comment, ...item.replies],
  );
  useMarkRead(
    place.projectId,
    "case_id" in place.subject ? place.subject.case_id : undefined,
    shown
      .filter((c) => !c.pending && c.author_actor_id !== actor.id)
      .reduce<string | undefined>((a, c) => (later(c.created_at, a) ? c.created_at : a), undefined),
    readThrough,
    seen,
  );
  useOutlinedInView(outlined);
  // The marker as the feed first read it, so the "New" rule stays where it was for the visit.
  const [since, setSince] = useState(readThrough);
  if (since === undefined && readThrough !== undefined) setSince(readThrough);
  const fresh = firstNew(shown, actor.id, since);
  type Thread = Extract<FeedItem, { kind: "comment" }>;
  /** A resolved thread folded to its line. */
  const foldedRow = (item: Thread) => (
    <ResolvedThread
      id={item.comment.id}
      resolver={item.comment.resolved_by_actor_id ?? null}
      comments={1 + item.replies.length}
      onOpen={() => {
        // The line leaves for the thread; focus goes to its first comment, which takes its id.
        requestAnimationFrame(() => focusShown(document.getElementById(rowId(item.comment.id))));
      }}
    />
  );
  /**
   * A resolved thread: one disclosure (`Collapsible`, which says it is open), its folded line or
   * its Collapse the trigger, and the thread its panel (final review S13).
   */
  const resolvedRow = (item: Thread, folded: boolean) => (
    <Collapsible
      key={item.comment.id}
      open={!folded}
      onOpenChange={(on) => open(item.comment.id, on)}
      render={<li className={folded ? "py-2" : "flex flex-col gap-3 py-3"} />}
    >
      {folded ? foldedRow(item) : <CollapseThread id={item.comment.id} />}
      <CollapsibleContent className="flex flex-col gap-3">
        {!folded && threadBody(item)}
      </CollapsibleContent>
    </Collapsible>
  );
  /** A thread open: its first comment, its replies, and the field to reply. */
  const threadRow = (item: Thread) => (
    <li key={item.comment.id} className="flex flex-col gap-3 py-3">
      {threadBody(item)}
    </li>
  );
  const threadBody = (item: Thread) => (
    <>
      {fresh === item.comment.id && newRule}
      {row(
        item.comment,
        mayComment && !item.comment.pending ? () => setReplying(item.comment.id) : undefined,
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
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col divide-y">
        {folded(items).map((item) =>
          item.kind === "resolution" ? (
            <ResolutionRow
              key={item.resolution.id}
              resolution={item.resolution}
              onShow={() => {
                open(item.resolution.comment_id, true);
                requestAnimationFrame(() =>
                  focusShown(document.getElementById(rowId(item.resolution.comment_id))),
                );
              }}
            />
          ) : item.kind !== "comment" ? (
            entryRow(item, reasonOf)
          ) : item.comment.resolved_at ? (
            resolvedRow(item, isFolded(item.comment))
          ) : (
            threadRow(item)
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
      </div>
    </div>
  );
}

/**
 * A thread resolved or reopened, in its place in the History (final review CMP-6), as GitHub's
 * timeline says "marked this conversation as resolved": who and when, and Show thread, which
 * opens the thread where it stands and moves focus to its first comment.
 */
function ResolutionRow({
  resolution,
  onShow,
}: {
  resolution: ThreadResolution;
  onShow: () => void;
}) {
  const nameOf = useActorNames();
  // Named as the audit log names who acted (`whoActed`).
  const who = whoActed(resolution.actor_id, nameOf);
  return (
    <li className="flex flex-wrap items-start gap-x-3 py-2.5 text-sm">
      <p className="min-w-0 flex-1 text-pretty text-muted-foreground max-md:basis-full">
        {who} {resolution.resolved ? "resolved" : "reopened"} a thread.{" "}
        <button
          type="button"
          onClick={onShow}
          className="rounded-xs text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          Show thread
        </button>
      </p>
      <RelativeTime at={resolution.created_at} className="shrink-0 text-xs text-muted-foreground" />
    </li>
  );
}

/** An entry's row, or a run's, folded under its first. */
const entryRow = (
  item: Exclude<FeedItem, { kind: "comment" | "resolution" }>,
  reasonOf: (entry: HistoryEntryPublic) => string | null | undefined,
) =>
  item.kind === "run" ? (
    <HistoryRun key={item.entries[0]?.id} entries={item.entries} reasonOf={reasonOf} />
  ) : (
    <HistoryRow key={item.entry.id} entry={item.entry} reason={reasonOf(item.entry)} />
  );

/** Scrolls the comment `id` into the middle of its pane once it shows, once for each comment. */
function useOutlinedInView(id: string | undefined) {
  const done = useRef<string>(undefined);
  useEffect(() => {
    if (!id || done.current === id) return;
    const element = document.getElementById(rowId(id));
    if (!element) return;
    done.current = id;
    centreInScroller(element);
  });
}

/**
 * Scrolls `element` to the middle of the region that scrolls it, and only that region, so a pane
 * beside a list moves while the page around it, whose overflow is hidden, stays put.
 */
function centreInScroller(element: HTMLElement) {
  let scroller = element.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
    scroller = scroller.parentElement;
  if (!scroller) return;
  const box = element.getBoundingClientRect();
  const frame = scroller.getBoundingClientRect();
  scroller.scrollTop += box.top - frame.top - (frame.height - box.height) / 2;
}

/** A comment linked by `#comment-{id}` (docs/client/case-page.md, Comments). */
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
  return { revealed: giveUp ? thread : undefined, highlighted, thread };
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
  outlined = false,
  editing,
  onEdit,
  onEditEnd,
  onReply,
  onDelete,
  deleteError,
  earlier,
  onResolve,
}: {
  place: CommentPlace;
  comment: Comment;
  /** Why its citation is of an earlier version, which its mark's tooltip says; null when it is not. */
  earlier: string | null;
  /** Resolves or reopens its thread, on a thread's first comment. */
  onResolve?: (resolved: boolean) => void;
  mayComment: boolean;
  highlighted: boolean;
  /** Outlined in the accent: the comment a notice is about. */
  outlined?: boolean;
  editing: boolean;
  onEdit: () => void;
  onEditEnd: () => void;
  onReply?: () => void;
  /** Deletes the comment under a toast saying `title`, which names whose it was. */
  onDelete: (title: string) => void;
  /** Why the server refused the delete the toast held. */
  deleteError: Error | undefined;
}) {
  const session = useSession();
  const nameOf = useActorNames();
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
  const [history, setHistory] = useState(false);
  const waiting = waitingLabel(comment);
  const name = nameOf(comment.author_actor_id) ?? "Unknown";
  const focusRow = () => focusShown(document.getElementById(rowId(comment.id)));
  // A browser that refuses the clipboard says so at the row.
  const [copyProblem, setCopyProblem] = useState<string>();
  const copy = () => {
    const url = new URL(window.location.href);
    if ("case_id" in place.subject) url.searchParams.set("tab", "history");
    url.hash = rowId(comment.id);
    setCopyProblem(undefined);
    void copyLink(url.toString(), "the comment", { onRefused: setCopyProblem });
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
          // The comment a notice points to, outlined, is marked current, so it is heard as well as seen.
          aria-current={outlined}
          className={cn(
            "group/comment -mx-2 flex flex-col gap-1 rounded-md px-2 py-1 outline-none transition-colors duration-1000 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
            { "bg-muted": highlighted, "-mx-3 px-3 py-2 ring-1 ring-brand": outlined },
          )}
        />
      }
    >
      <div className="flex min-h-7 items-center gap-x-2 text-sm">
        <span className="min-w-0 truncate font-medium">
          <ActorName id={comment.author_actor_id} />
        </span>
        {waiting && <span className="shrink-0 text-xs text-muted-foreground">{waiting}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-x-2 pointer-coarse:-my-2">
          {/* The permalink takes focus, so it carries the exact time's tooltip (review S5). */}
          <TimeTip at={comment.created_at}>
            <a
              href={`#${rowId(comment.id)}`}
              className="rounded-xs text-xs text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
            >
              <RelativeTime at={comment.created_at} inside />
            </a>
          </TimeTip>
          <EarlierVersion earlier={earlier} />
          {editedAt && (
            <DisclosureTrigger title={formatDateTime(editedAt)}>Edited</DisclosureTrigger>
          )}
        </span>
        {live && (
          <ActionsMenu
            label={`Actions for the comment by ${name}`}
            // Kept in its place but hidden while the comment is edited.
            hidden={editing}
            className={onRow}
            actions={[
              ...(onReply ? [{ label: "Reply", run: onReply, opens: true }] : []),
              ...(editable ? [{ label: "Edit", run: onEdit, opens: true }] : []),
              ...resolveActions(comment, onResolve),
              { label: "Copy link", run: copy, inGesture: true },
              ...(deletable
                ? [
                    {
                      label: "Delete",
                      run: () => {
                        onDelete(own ? "Deleted your comment" : `Deleted ${name}'s comment`);
                        // On the row once the menu and its control, which leave with the comment, are gone.
                        requestAnimationFrame(focusRow);
                      },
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
      <FieldProblem id={`${rowId(comment.id)}-copy`} problem={copyProblem} alert />
      {deleteError && <ErrorMessage error={deleteError} />}
    </Collapsible>
  );
}

/**
 * "On an earlier version" beside a comment whose citation the case has moved past, as GitHub's
 * "Outdated", with why in its tooltip and to a screen reader (wave 7, CMP-6).
 */
function EarlierVersion({ earlier }: { earlier: string | null }) {
  if (!earlier) return null;
  return (
    <Tip label={earlier}>
      <span className="text-xs text-warning">
        On an earlier version
        <span className="sr-only">. {earlier}</span>
      </span>
    </Tip>
  );
}

/** Resolve thread, or Reopen thread once resolved, on a thread's first comment (Linear's words). */
const resolveActions = (comment: Comment, onResolve?: (resolved: boolean) => void) =>
  !onResolve
    ? []
    : [
        comment.resolved_at
          ? { label: "Reopen thread", run: () => onResolve(false) }
          : { label: "Resolve thread", run: () => onResolve(true) },
      ];

/**
 * A resolved thread folded to one line (wave 7, CMP-6), as Linear folds one: who resolved it and how
 * many comments it holds, which opens the thread in place.
 */
function ResolvedThread({
  id,
  resolver,
  comments,
  onOpen,
}: {
  id: string;
  resolver: string | null;
  comments: number;
  onOpen: () => void;
}) {
  const nameOf = useActorNames();
  // The row reaches past the feed's edge by its own padding, so its text lines up with the comments.
  return (
    <div className="-mx-2">
      <CollapsibleTrigger
        id={rowId(id)}
        onClick={onOpen}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
        {resolvedLine((resolver && nameOf(resolver)) || "someone", comments)}
      </CollapsibleTrigger>
    </div>
  );
}

/** A resolved thread opened in place, folded again by Collapse, its disclosure's own trigger. */
function CollapseThread({ id }: { id: string }) {
  return (
    <CollapsibleTrigger
      onClick={() => requestAnimationFrame(() => focusShown(document.getElementById(rowId(id))))}
      className="flex w-fit items-center gap-2 rounded-xs text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      <CheckCircle2Icon aria-hidden className="size-4 shrink-0 text-success" />
      Resolved · Collapse
    </CollapsibleTrigger>
  );
}

/**
 * Resolving a thread, held under its toast for the Undo window before it is sent, as a comment's
 * delete is (`useHeldWrite`), so an undone resolve never leaves the browser and tells no webhook
 * (review S2). While held or sending it shows as pressed; once the server answers, or refuses, the
 * comments read back decide, so another tab's later change is never painted over (review B3).
 */
function useResolveThread(place: CommentPlace) {
  const { actor } = useSession();
  const write = useHeldWrite("resolve-comment", {
    invalidates: [commentList(place.subject).queryKey],
    idOf: (input) => input.comment_id,
  });
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map());
  const waiting = (id: string) => {
    const state = write.stateOf(id)?.state;
    return state === "held" || state === "sending";
  };
  return {
    send: (comment: Comment, resolved: boolean) => {
      setPressed((was) => new Map(was).set(comment.id, resolved));
      write.hold(
        { comment_id: comment.id, resolved },
        resolved ? "Resolved the thread" : "Reopened the thread",
      );
    },
    /** `comment` as the reader's press shows it, while the press is held or being sent. */
    shown: (comment: Comment): Comment => {
      const resolved = pressed.get(comment.id);
      if (resolved === undefined || !waiting(comment.id)) return comment;
      return {
        ...comment,
        resolved_at: resolved ? (comment.resolved_at ?? new Date().toISOString()) : null,
        resolved_by_actor_id: resolved ? (comment.resolved_by_actor_id ?? actor.id) : null,
      };
    },
    /** Why the server refused it, said by the comment. */
    error: (id: string) => {
      const held = write.stateOf(id);
      return held?.state === "failed" ? held.error : undefined;
    },
  };
}

/** Why a comment's citation is of an earlier version, from the case's evidence; none off a case. */
function useEarlierVersions(place: CommentPlace) {
  const caseId = "case_id" in place.subject ? place.subject.case_id : "";
  const evidence = useQuery({
    ...caseOptions(place.projectId ?? "", caseId),
    enabled: caseId !== "" && place.projectId !== undefined,
    select: (detail) => detail.evidence,
  }).data;
  return (body: string | null) => (evidence ? earlierVersionOf(body, evidence) : null);
}

/**
 * Deleting a comment, Gmail's Undo send: the comment shows as deleted at once, in the store and so
 * wherever it shows, and the toast says whose, "Deleted your comment", with Undo; the delete is sent once the
 * toast closes, and Undo sends nothing and puts the comment back.
 */
function useDeleteComment(place: CommentPlace) {
  const { actor } = useSession();
  const remove = useHeldWrite("delete-comment", {
    invalidates: [commentList(place.subject).queryKey],
    idOf: (input) => input.comment_id,
    store: {
      model: "comment",
      edit: (store, { comment_id }) =>
        store.update(comment_id, (c) => deleted(c as Comment, actor.id)),
    },
  });
  return {
    hold: remove.hold,
    hiding: (id: string) => {
      const state = remove.stateOf(id)?.state;
      return state === "held" || state === "sending";
    },
    error: (id: string) => {
      const held = remove.stateOf(id);
      return held?.state === "failed" ? held.error : undefined;
    },
  };
}

/** A comment as the server shows it once `actorId` has deleted it. */
const deleted = (comment: Comment, actorId: string): Comment => ({
  ...comment,
  body: null,
  edited_at: null,
  deleted_at: comment.deleted_at ?? new Date().toISOString(),
  deleted_by_actor_id: comment.deleted_by_actor_id ?? actorId,
});

function waitingLabel(comment: Comment): string | null {
  if (!comment.pending && !comment.saving) return null;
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
  // Deleted elsewhere while edited or saved, it keeps what was typed, and why, above the note.
  const deleted = comment.body === null && <DeletedNote comment={comment} />;
  if (deleted && !editing) return deleted;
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
function useSave(queryKey: Key) {
  return useWrite("update-comment", {
    invalidates: [queryKey],
    store: {
      model: "comment",
      edit: (store, { comment_id, body }) =>
        store.update(comment_id, (c) => ({ ...c, body, saving: true as const })),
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
