import { textareaClasses } from "@ofrecord/ui/classes/textarea";
import { Button } from "@ofrecord/ui/components/button";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, type Ref, Suspense, useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { apple } from "@/components/shell/command-palette";
import { ApiError, type Input } from "@/lib/api";
import type { Page } from "@/lib/collections";
import { COMPOSER, composerFocusWanted, useMentionable } from "@/lib/comments";
import { uuidv7 } from "@/lib/ids";
import { useSession } from "@/lib/session";
import { type Comment, type CommentSubject, commentList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import type { CommentEditorHandle } from "./comment-editor";

const CommentEditor = lazy(() =>
  import("./comment-editor").then((m) => ({ default: m.CommentEditor })),
);

/** Starts loading the editor's code, which the feed asks for as it shows. */
export const prefetchEditor = () => void import("./comment-editor");

const commentWords = { label: "Comment", placeholder: "Leave a comment", posted: "Comment posted" };
const replyWords = { label: "Reply", placeholder: "Reply", posted: "Reply posted" };
const editWords = { ...commentWords, label: "Edit comment", send: "Save" };

/** Changing a comment of the reader's in place: its body, how it is saved, and a failed save. */
export interface CommentEdit {
  comment: Comment;
  /** What a failed save sent, which the field opens with again. */
  text?: string | undefined;
  error: unknown;
  onSave: (body: string) => void;
}

/** What each field holds unsent, by subject and thread, in this tab's memory alone. */
const drafts = new Map<string, string>();

/** Where a comment is: its subject, a case or a record, and the project holding it. */
export interface CommentPlace {
  subject: CommentSubject;
  projectId: string | undefined;
}

/**
 * A comment's field and its send, at the end of the feed or under a thread
 * (docs/client-architecture.md, Comments).
 */
export function CommentComposer({
  place,
  parentId,
  standing = false,
  onEditLast,
  onClose,
}: {
  place: CommentPlace;
  parentId?: string;
  /** A thread's one-line field, which grows while it has focus. */
  standing?: boolean;
  /** ArrowUp in the empty field: edits the reader's newest live comment here, if there is one. */
  onEditLast?: () => boolean;
  onClose?: () => void;
}) {
  const draft = `${Object.values(place.subject)[0]}:${parentId ?? ""}`;
  const words = parentId ? replyWords : commentWords;
  const [text, setText] = useState(() => drafts.get(draft) ?? "");
  const typed = useRef(text);
  const [posted, setPosted] = useState("");
  const editor = useRef<CommentEditorHandle>(null);
  const { actor } = useSession();
  const queryClient = useQueryClient();
  const { queryKey } = commentList(place.subject);
  const write = useWrite("create-comment", {
    invalidates: [queryKey],
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const row = pendingRow(place, input, actor.id);
      queryClient.setQueryData<Page<Comment>>(
        queryKey,
        (page) => page && { ...page, items: [...page.items, row] },
      );
    },
  });
  const keep = (value: string) => {
    typed.current = value;
    setText(value);
    if (value) drafts.set(draft, value);
    else drafts.delete(draft);
  };
  const send = () => {
    const body = typed.current.trim();
    if (!body) return;
    keep("");
    editor.current?.setMarkdown("");
    setPosted("");
    write.mutate(
      {
        id: uuidv7(),
        ...place.subject,
        ...(parentId ? { parent_comment_id: parentId } : {}),
        body,
      },
      {
        onSuccess: () => setPosted(words.posted),
        // What was sent comes back, unless something new has been typed since.
        onError: () => {
          if (typed.current) return;
          keep(body);
          editor.current?.setMarkdown(body);
        },
      },
    );
  };
  return (
    <CommentField
      place={place}
      fieldId={parentId ? `reply-${parentId}` : COMPOSER}
      words={words}
      text={text}
      sendable={text.trim() !== ""}
      error={write.error}
      standing={standing}
      editor={editor}
      autoFocus={parentId ? () => !standing : composerFocusWanted}
      announced={posted}
      onChange={(value) => {
        keep(value);
        if (write.error) write.reset();
      }}
      onSend={send}
      onEscape={text ? undefined : onClose}
      {...(onEditLast ? { onEditLast } : {})}
      {...(onClose ? { onClose } : {})}
    />
  );
}

/**
 * A comment of the reader's changed in place: Save, while the body has changed and is not blank,
 * and Cancel; Cmd or Ctrl with Enter saves and Escape cancels. It keeps no draft.
 */
export function CommentEditField({
  place,
  edit,
  onClose,
}: {
  place: CommentPlace;
  edit: CommentEdit;
  onClose: () => void;
}) {
  const [text, setText] = useState(edit.text ?? edit.comment.body ?? "");
  const body = text.trim();
  const sendable = body !== "" && body !== edit.comment.body;
  return (
    <CommentField
      place={place}
      fieldId={`edit-${edit.comment.id}`}
      words={editWords}
      text={text}
      sendable={sendable}
      error={edit.error}
      autoFocus={() => true}
      onChange={setText}
      onSend={() => sendable && edit.onSave(body)}
      onEscape={onClose}
      onClose={onClose}
    />
  );
}

/**
 * The field and its buttons, which a new comment and an edit share: the editor, which holds its
 * place until its code arrives, the send inside its frame on a desktop, Cancel, the key and how to
 * format, and the server's problem with what was sent.
 */
function CommentField({
  place,
  fieldId,
  words,
  text,
  sendable,
  error,
  standing = false,
  editor,
  autoFocus,
  announced,
  onChange,
  onSend,
  onEscape,
  onEditLast,
  onClose,
}: {
  place: CommentPlace;
  fieldId: string;
  words: typeof commentWords & { send?: string };
  text: string;
  sendable: boolean;
  error: unknown;
  standing?: boolean;
  editor?: Ref<CommentEditorHandle>;
  autoFocus: () => boolean;
  announced?: string;
  onChange: (markdown: string) => void;
  onSend: () => void;
  /** Escape in the field; without it, Escape moves to the send button and keeps the text. */
  onEscape?: (() => void) | undefined;
  onEditLast?: () => boolean;
  onClose?: () => void;
}) {
  const sendButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const mentionable = useMentionable(place.subject, place.projectId);
  const problem = bodyProblem(error);
  const { label, placeholder } = words;
  return (
    <div className={cn("@container flex flex-col gap-2", standing && "group")}>
      <Suspense
        fallback={
          <div
            aria-busy="true"
            className={cn(
              textareaClasses,
              "text-muted-foreground",
              standing && "min-h-9 max-md:min-h-11",
            )}
          >
            {placeholder}
          </div>
        }
      >
        <CommentEditor
          {...(editor ? { ref: editor } : {})}
          id={fieldId}
          label={label}
          placeholder={placeholder}
          describedBy={`${id}-hint${problem ? ` ${id}-error` : ""}`}
          invalid={problem !== undefined}
          initial={text}
          compact={standing}
          autoFocus={autoFocus}
          people={mentionable.people}
          onFocus={mentionable.want}
          {...(onEditLast ? { onEmptyArrowUp: onEditLast } : {})}
          onChange={onChange}
          onSubmit={onSend}
          onEscape={onEscape ?? (() => sendButton.current?.focus())}
        />
      </Suspense>
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 md:pointer-events-none md:-mt-12 md:flex-row-reverse md:flex-nowrap md:self-end md:pr-2",
          standing && "hidden group-focus-within:flex",
        )}
      >
        <Button
          ref={sendButton}
          size="sm"
          touch
          disabled={!sendable}
          focusableWhenDisabled
          onClick={onSend}
          aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
          className="max-md:w-full md:pointer-events-auto"
        >
          {words.send ?? label}
        </Button>
        {onClose && (
          <Button
            variant="ghost"
            size="sm"
            touch
            onClick={onClose}
            className="max-md:w-full md:pointer-events-auto"
          >
            Cancel
          </Button>
        )}
        <p
          id={`${id}-hint`}
          className="flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground max-md:hidden @max-sm:sr-only"
        >
          <Kbd aria-hidden>{apple ? "⌘ Enter" : "Ctrl Enter"}</Kbd>
          <span>
            {"case_id" in place.subject
              ? "Markdown for formatting, @ to mention"
              : "Markdown for formatting"}
          </span>
        </p>
      </div>
      {/* An edit's field opens again with its problem; the composer's stays where it was. */}
      <FieldProblem id={id} problem={problem} alert={!editor} />
      {error && !problem ? <ErrorMessage error={error} /> : null}
      <div role="status" className="sr-only">
        {announced}
      </div>
    </div>
  );
}

/** The comment as posted, shown at once, marked as not yet confirmed. */
const pendingRow = (
  place: CommentPlace,
  input: Input<"create-comment">,
  authorId: string,
): Comment => ({
  id: input.id as string,
  project_id: place.projectId ?? null,
  case_id: null,
  record_id: null,
  ...place.subject,
  parent_comment_id: input.parent_comment_id ?? null,
  body: input.body,
  author_actor_id: authorId,
  channel: "web",
  deleted_at: null,
  deleted_by_actor_id: null,
  edited_at: null,
  created_at: new Date().toISOString(),
  pending: true,
});

/** The server's problem with what was typed, which shows at the field. */
const bodyProblem = (error: unknown) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path[0] === "body")?.message
    : undefined;
