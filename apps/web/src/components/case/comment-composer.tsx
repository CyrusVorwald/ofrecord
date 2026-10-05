import type { CaseDetail } from "@ofrecord/schemas";
import { textareaClasses } from "@ofrecord/ui/classes/textarea";
import { Button } from "@ofrecord/ui/components/button";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { apple } from "@/components/shell/command-palette";
import { ApiError, type Input } from "@/lib/api";
import type { Page } from "@/lib/collections";
import { COMPOSER, composerFocusWanted } from "@/lib/comments";
import { uuidv7 } from "@/lib/ids";
import { useSession } from "@/lib/session";
import { type Comment, commentList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import type { CommentEditorHandle } from "./comment-editor";

const CommentEditor = lazy(() =>
  import("./comment-editor").then((m) => ({ default: m.CommentEditor })),
);

/** Starts loading the editor's code, which the feed asks for as it shows. */
export const prefetchEditor = () => void import("./comment-editor");

const commentWords = { label: "Comment", placeholder: "Leave a comment", posted: "Comment posted" };
const replyWords = { label: "Reply", placeholder: "Reply", posted: "Reply posted" };

/** What each field holds unsent, by case and thread, in this tab's memory alone. */
const drafts = new Map<string, string>();

/**
 * A comment's field and its send, at the end of the feed or under a thread
 * (docs/client-architecture.md, Comments).
 */
export function CommentComposer({
  detail,
  parentId,
  standing = false,
  onClose,
}: {
  detail: CaseDetail;
  parentId?: string;
  /** A thread's one-line field, which grows while it has focus. */
  standing?: boolean;
  onClose?: () => void;
}) {
  const caseId = detail.case.id;
  const draft = `${caseId}:${parentId ?? ""}`;
  const words = parentId ? replyWords : commentWords;
  const [text, setText] = useState(() => drafts.get(draft) ?? "");
  const typed = useRef(text);
  const [posted, setPosted] = useState("");
  const editor = useRef<CommentEditorHandle>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { actor } = useSession();
  const queryClient = useQueryClient();
  const { queryKey } = commentList(caseId);
  const write = useWrite("create-comment", {
    invalidates: [queryKey],
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const row = pendingRow(detail, input, actor.id);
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
      { id: uuidv7(), case_id: caseId, ...(parentId ? { parent_comment_id: parentId } : {}), body },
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
  const problem = bodyProblem(write.error);
  const { label, placeholder } = words;
  return (
    <div className={cn("flex flex-col gap-2", standing && "group")}>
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
          ref={editor}
          id={parentId ? `reply-${parentId}` : COMPOSER}
          label={label}
          placeholder={placeholder}
          describedBy={`${id}-hint${problem ? ` ${id}-error` : ""}`}
          invalid={problem !== undefined}
          initial={text}
          compact={standing}
          autoFocus={parentId ? () => !standing : composerFocusWanted}
          onChange={(value) => {
            keep(value);
            if (write.error) write.reset();
          }}
          onSubmit={send}
          onEscape={onClose && !text ? onClose : () => sendButton.current?.focus()}
        />
      </Suspense>
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 md:-mt-12 md:flex-row-reverse md:self-end md:pr-2",
          standing && "hidden group-focus-within:flex",
        )}
      >
        <Button
          ref={sendButton}
          size="sm"
          touch
          disabled={!text.trim()}
          focusableWhenDisabled
          onClick={send}
          aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
          className="max-md:w-full"
        >
          {label}
        </Button>
        {onClose && (
          <Button variant="ghost" size="sm" touch onClick={onClose} className="max-md:w-full">
            Cancel
          </Button>
        )}
        <p
          id={`${id}-hint`}
          className="flex items-center gap-2 text-xs text-muted-foreground max-md:hidden"
        >
          <Kbd aria-hidden>{apple ? "⌘ Enter" : "Ctrl Enter"}</Kbd>
          <span>Markdown for formatting</span>
        </p>
      </div>
      <FieldProblem id={id} problem={problem} />
      {write.error && !problem && <ErrorMessage error={write.error} />}
      <div role="status" className="sr-only">
        {posted}
      </div>
    </div>
  );
}

/** The comment as posted, shown at once, marked as not yet confirmed. */
const pendingRow = (
  detail: CaseDetail,
  input: Input<"create-comment">,
  authorId: string,
): Comment => ({
  id: input.id as string,
  project_id: detail.case.project_id,
  case_id: detail.case.id,
  record_id: null,
  parent_comment_id: input.parent_comment_id ?? null,
  body: input.body,
  author_actor_id: authorId,
  channel: "web",
  deleted_at: null,
  deleted_by_actor_id: null,
  created_at: new Date().toISOString(),
  pending: true,
});

/** The server's problem with what was typed, which shows at the field. */
const bodyProblem = (error: unknown) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path[0] === "body")?.message
    : undefined;
