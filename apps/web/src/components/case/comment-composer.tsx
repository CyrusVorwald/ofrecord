import { Button } from "@ofrecord/ui/components/button";
import { textareaClasses } from "@ofrecord/ui/components/textarea";
import { cn } from "@ofrecord/ui/lib/utils";
import { lazy, type Ref, Suspense, useId, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { problemAt } from "@/components/fields";
import { type MentionBlock, UnlinkedMentions } from "@/components/pages/unlinked-mentions";
import { isTransient } from "@/lib/api";
import { COMPOSER, composerFocusWanted, useMentionable } from "@/lib/comments";
import { useAnswer } from "@/lib/form-answer";
import { useOnline } from "@/lib/online";
import { pendingRow } from "@/lib/pending-comment";
import { SEND_KEY, SendKeyHint } from "@/lib/send-keys";
import { useSession } from "@/lib/session";
import { type Comment, type CommentSubject, commentList } from "@/lib/tables";
import { useUnsentText } from "@/lib/unsent";
import { useRoundKey, useWrite } from "@/lib/writes";
import type { CommentEditorHandle } from "./comment-editor";

const CommentEditor = lazy(() =>
  import("./comment-editor").then((m) => ({ default: m.CommentEditor })),
);

/** Starts loading the editor's code, which the feed asks for as it shows. */
export const prefetchEditor = () => void import("./comment-editor");

const commentWords = { label: "Comment", placeholder: "Leave a comment", posted: "Comment posted" };
const replyWords = { label: "Reply", placeholder: "Reply", posted: "Reply posted" };
const editWords = { ...commentWords, label: "Edit comment", send: "Save" };

/**
 * Offline a comment is refused, not queued, as Slack refuses a message: the text stays and the
 * field says why once something is typed, and nothing sends itself on reconnecting.
 */
const OFFLINE = "You are offline. Comments need a connection.";

/** Changing a comment of the reader's in place: its body, how it is saved, and a failed save. */
export interface CommentEdit {
  comment: Comment;
  /** What a failed save sent, which the field opens with again. */
  text?: string | undefined;
  error: unknown;
  onSave: (body: string) => void;
}

/** Where a comment is: its subject, a case or a record, and the project holding it. */
export interface CommentPlace {
  subject: CommentSubject;
  projectId: string | undefined;
}

/**
 * A comment's field and its send, at the end of the feed or under a thread
 * (docs/client/case-page.md, Comments).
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
  /** A thread's one-line field, its Reply at its end, which keeps its size on focus (S8). */
  standing?: boolean;
  /** ArrowUp in the empty field: edits the reader's newest live comment here, if there is one. */
  onEditLast?: () => boolean;
  onClose?: () => void;
}) {
  const words = parentId ? replyWords : commentWords;
  const editor = useRef<CommentEditorHandle>(null);
  const online = useOnline();
  // Unsent words are kept on the server for the writer alone, so a reload or another device has them.
  const unsent = useUnsentText(
    place.subject,
    parentId ? `reply:${parentId}` : "comment",
    (body) => {
      typed.current = body;
      editor.current?.setMarkdown(body);
    },
  );
  const text = unsent.text;
  const typed = useRef(text);
  const [posted, setPosted] = useState("");
  const [blocks, setBlocks] = useState<MentionBlock[]>([]);
  // A send whose text came back into the empty field: why, until the field changes.
  const [returned, setReturned] = useState<unknown>(null);
  // With what a server's dry run found merged in, as `useWrite` shows its own error.
  const returnedNow = useAnswer(returned);
  // Sends that failed while new words were typed, kept under the field until sent again or
  // discarded (quality web-9b, A).
  const [failed, setFailed] = useState<FailedComment[]>([]);
  const failures = useRef(0);
  const { actor } = useSession();
  const { queryKey } = commentList(place.subject);
  const write = useWrite("create-comment", {
    invalidates: [queryKey],
    store: {
      model: "comment",
      edit: (store, input) => store.insert(pendingRow(place, input, actor.id)),
    },
  });
  const round = useRoundKey();
  const keep = (value: string) => {
    typed.current = value;
    unsent.keep(value);
  };
  // Under the round's key and id: a press again after a lost answer is the same comment, which the
  // server replays (web-8, f-6). The round is the body's, since a second comment may be sent while
  // the first is out, and its answer must not end the first's round (web-8c).
  const post = (body: string) =>
    round.send(
      (key, id) =>
        write.mutateAsync(
          { id, ...place.subject, ...(parentId ? { parent_comment_id: parentId } : {}), body },
          key,
        ),
      body,
    );
  const keepFailed = (body: string, error: unknown) => {
    failures.current += 1;
    const id = failures.current;
    setFailed((was) => [...was, { id, body, error }]);
  };
  const send = () => {
    const body = typed.current.trim();
    if (!body || !online) return;
    typed.current = "";
    unsent.clear();
    editor.current?.setMarkdown("");
    setPosted("");
    setReturned(null);
    void post(body).then(
      () => setPosted(words.posted),
      // What was sent comes back with why, unless something new has been typed since: then it is
      // said under the field, not lost.
      (error: unknown) => {
        if (typed.current) return keepFailed(body, error);
        keep(body);
        editor.current?.setMarkdown(body);
        setReturned(error);
      },
    );
  };
  const drop = (id: number) => setFailed((was) => was.filter((f) => f.id !== id));
  const focusField = () =>
    document.getElementById(parentId ? `reply-${parentId}` : COMPOSER)?.focus();
  const sendAgain = (gone: FailedComment) => {
    drop(gone.id);
    // The line and its button go at the press, so focus goes to the field, as Discard's does.
    focusField();
    setPosted("");
    void post(gone.body).then(
      () => setPosted(words.posted),
      (error: unknown) => keepFailed(gone.body, error),
    );
  };
  const onCase =
    "case_id" in place.subject && place.projectId
      ? { project_id: place.projectId, case_id: place.subject.case_id }
      : null;
  return (
    <>
      <CommentField
        place={place}
        fieldId={parentId ? `reply-${parentId}` : COMPOSER}
        words={words}
        text={text}
        sendable={text.trim() !== ""}
        offline={!online}
        error={returnedNow}
        standing={standing}
        editor={editor}
        autoFocus={parentId ? () => !standing : composerFocusWanted}
        announced={posted}
        onChange={(value) => {
          keep(value);
          setBlocks(editor.current?.mentionBlocks() ?? []);
          if (returned) setReturned(null);
        }}
        onSend={send}
        onEscape={text ? undefined : onClose}
        {...(onEditLast ? { onEditLast } : {})}
        {...(onClose ? { onClose } : {})}
      />
      <NotPosted
        failed={failed}
        fieldEmpty={text.trim() === ""}
        onSendAgain={sendAgain}
        onEdit={(gone) => {
          drop(gone.id);
          keep(gone.body);
          editor.current?.setMarkdown(gone.body);
          focusField();
        }}
        onDiscard={(gone) => {
          drop(gone.id);
          focusField();
        }}
      />
      {onCase && <UnlinkedMentions at={onCase} source={editor} blocks={blocks} enabled />}
    </>
  );
}

/** A comment whose send failed while new words were typed in the field. */
interface FailedComment {
  id: number;
  body: string;
  error: unknown;
}

/** The first words of a comment, as its line under the field names it. */
const firstWords = (body: string) => (body.length > 60 ? `${body.slice(0, 59)}…` : body);

/**
 * The comments that failed while new words were typed, under the field in the order sent, each
 * "Not posted:" with its first words, why, Send again where trying again can help (a failure of
 * the network or of the server's own, as `LoadError` offers Try again), Edit where it cannot (a
 * refusal), which puts the words back in the field once it is empty, and Discard. Slack keeps a
 * failed message in its place in the list, marked failed; here the feed's store holds no failed
 * state, and a toast may not say a problem (docs/client-architecture.md, Toasts and undo), so it is
 * said under the field where it was typed.
 */
function NotPosted({
  failed,
  fieldEmpty,
  onSendAgain,
  onEdit,
  onDiscard,
}: {
  failed: FailedComment[];
  /** Whether the field is empty, which Edit needs, so no words typed there are lost. */
  fieldEmpty: boolean;
  onSendAgain: (comment: FailedComment) => void;
  onEdit: (comment: FailedComment) => void;
  onDiscard: (comment: FailedComment) => void;
}) {
  const id = useId();
  if (failed.length === 0) return null;
  return (
    <ul aria-label="Not posted" className="flex flex-col gap-3">
      {failed.map((f) => (
        <NotPostedLine
          key={f.id}
          failed={f}
          id={`${id}-${f.id}`}
          fieldEmpty={fieldEmpty}
          onSendAgain={onSendAgain}
          onEdit={onEdit}
          onDiscard={onDiscard}
        />
      ))}
    </ul>
  );
}

/** One comment not posted: its first words, why, and what can be done with it. */
function NotPostedLine({
  failed: f,
  id,
  fieldEmpty,
  onSendAgain,
  onEdit,
  onDiscard,
}: {
  failed: FailedComment;
  /** The line's own id, which its buttons are described by. */
  id: string;
  /** Whether the field is empty, which Edit needs, so no words typed there are lost. */
  fieldEmpty: boolean;
  onSendAgain: (comment: FailedComment) => void;
  onEdit: (comment: FailedComment) => void;
  onDiscard: (comment: FailedComment) => void;
}) {
  // With what a server's dry run found merged in, as `useWrite` shows its own error.
  const error = useAnswer(f.error);
  return (
    <li className="flex flex-col gap-1 text-sm">
      <p id={id} className="font-medium">
        Not posted: {firstWords(f.body)}
      </p>
      <ErrorMessage error={error} />
      <div className="flex flex-wrap gap-2">
        {isTransient(error) ? (
          <Button
            variant="outline"
            size="sm"
            touch
            aria-describedby={id}
            onClick={() => onSendAgain(f)}
          >
            Send again
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            touch
            disabled={!fieldEmpty}
            focusableWhenDisabled
            aria-describedby={fieldEmpty ? id : `${id} ${id}-edit`}
            onClick={() => onEdit(f)}
          >
            Edit
          </Button>
        )}
        <Button variant="ghost" size="sm" touch aria-describedby={id} onClick={() => onDiscard(f)}>
          Discard
        </Button>
      </div>
      {!isTransient(error) && !fieldEmpty && (
        <p id={`${id}-edit`} className="text-muted-foreground">
          Edit puts it back in the field once the field is empty.
        </p>
      )}
    </li>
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
  const online = useOnline();
  const body = text.trim();
  const sendable = body !== "" && body !== edit.comment.body;
  return (
    <CommentField
      place={place}
      fieldId={`edit-${edit.comment.id}`}
      words={editWords}
      text={text}
      sendable={sendable}
      offline={!online}
      error={edit.error}
      autoFocus={() => true}
      onChange={setText}
      onSend={() => sendable && online && edit.onSave(body)}
      onEscape={onClose}
      onClose={onClose}
    />
  );
}

/**
 * The send row's place: under or over the foot of the composer's field, or, for a thread's one
 * line, its Reply inside the field's end, so the field keeps its size on focus (ST-1, review S8).
 * Over the foot, a coarse pointer's 44 px send lifts 16 px more, and the field's foot grows as
 * much (comment-editor.tsx), so it keeps its 12 px inset.
 */
const rowClasses = {
  open: {
    row: "flex flex-wrap items-center gap-x-3 gap-y-2 md:pointer-events-none md:-mt-12 md:flex-row-reverse md:flex-nowrap md:self-end md:pr-2 md:pointer-coarse:-mt-16",
    send: "max-md:w-full md:pointer-events-auto",
    hint: "flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground max-md:hidden @max-sm:sr-only",
  },
  standing: {
    row: "pointer-events-none -mt-9 flex h-9 items-center self-end pr-1 pointer-coarse:-mt-11 pointer-coarse:h-11",
    send: "pointer-events-auto",
    hint: "sr-only",
  },
};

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
  offline = false,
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
  /** Offline: the send is refused and, once something is typed, the field says why. */
  offline?: boolean;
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
  const send = rowClasses[standing ? "standing" : "open"];
  const id = useId();
  const mentionable = useMentionable(place.subject, place.projectId);
  const problem = problemAt(error, "body");
  const { label, placeholder } = words;
  // Said once something is typed, above the field as Slack says it, so it is in view with the
  // field however long the page; the shell's pill says the rest.
  const refused = offline && sendable;
  return (
    <div className="@container flex flex-col gap-2">
      <OfflineLine id={`${id}-offline`} shown={refused} />
      <Suspense
        fallback={
          <div
            aria-busy="true"
            className={cn(
              textareaClasses,
              "text-muted-foreground",
              standing && "min-h-9 pointer-coarse:min-h-11",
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
          describedBy={describedBy(id, problem !== undefined, refused)}
          invalid={problem !== undefined}
          initial={text}
          compact={standing}
          autoFocus={autoFocus}
          people={mentionable.people}
          cite={
            "case_id" in place.subject && place.projectId
              ? { project_id: place.projectId, case_id: place.subject.case_id }
              : undefined
          }
          onFocus={mentionable.want}
          {...(onEditLast ? { onEmptyArrowUp: onEditLast } : {})}
          onChange={onChange}
          onSubmit={onSend}
          onEscape={onEscape ?? (() => sendButton.current?.focus())}
        />
      </Suspense>
      <div className={send.row}>
        <Button
          ref={sendButton}
          size="sm"
          touch
          disabled={!sendable || offline}
          focusableWhenDisabled
          onClick={onSend}
          aria-keyshortcuts={SEND_KEY.aria}
          className={send.send}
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
        <p id={`${id}-hint`} className={send.hint}>
          <SendKeyHint />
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

/** What describes the field: the key's line, the server's problem, and why it cannot send now. */
const describedBy = (id: string, problem: boolean, refused: boolean) =>
  [`${id}-hint`, problem && `${id}-error`, refused && `${id}-offline`].filter(Boolean).join(" ");

/** Offline, above a field with something typed, why it cannot be sent. */
function OfflineLine({ id, shown }: { id: string; shown: boolean }) {
  return shown ? (
    <p id={id} className="text-sm text-muted-foreground">
      {OFFLINE}
    </p>
  ) : null;
}
