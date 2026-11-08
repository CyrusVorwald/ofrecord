import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import {
  type Dispatch,
  type FormEvent,
  type SetStateAction,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { ErrorMessage, LoadError } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import {
  endingSaid,
  type Following,
  type Lost,
  latestConversation,
  readAgainAt,
  type Scope,
  startersFor,
  type Turn,
  useAskStream,
  useAssistantAvailable,
  workedElsewhere,
} from "@/lib/assistant";
import { caseOptions } from "@/lib/case";
import { useOnline } from "@/lib/online";
import { AssistantAnswer } from "./assistant-answer";

/**
 * The reader's newest conversation about the scope and the field to ask in (docs/client-
 * architecture.md, The assistant). A question is followed as the server works it: the reads as
 * they happen and the text as it is written, labelled the assistant's and carrying no citation,
 * until the server has kept the turn, whose stored answer then takes its place with its citations,
 * coverage note, and Drafts. A dropped connection or a closed pane leaves the turn running, and the
 * page comes back to it; Stop ends it, and the server keeps what it had, saying it was stopped,
 * which the conversation then shows, with no word of a dropped connection. An answer the server
 * holds as still being worked that this tab does not follow, asked in another tab or lost with its
 * stream, is followed the same way, from its first event (quality F-1). An empty conversation,
 * once read, offers two or three questions from the case as it stands, which fill the box and send
 * nothing (CMP-11); while it is still being read, nothing says it is empty. A conversation that
 * could not be read says so, with Try again, and Ask waits until it is read.
 */
export function Conversation({ scope, autoFocus = false }: { scope: Scope; autoFocus?: boolean }) {
  const available = useAssistantAvailable();
  const stream = useAskStream(scope);
  const latest = useQuery({ ...latestConversation(scope), enabled: available === true });
  // The case page has read the case already; the pane reads that copy.
  const read = useQuery({
    ...caseOptions(
      scope.kind === "case" ? scope.project_id : "",
      scope.kind === "case" ? scope.case_id : "",
    ),
    enabled: scope.kind === "case" && available === true,
  });
  const [fresh, setFresh] = useState(false);
  const [text, setText] = useState("");
  const boxId = useId();
  // The answer's end is followed while the reader is at the end (f-2), and again from each ask.
  const scroller = useRef<HTMLElement>(null);
  const turns = useRef<HTMLOListElement>(null);
  const { follow } = useStickToBottom(scroller, turns);
  useFollowElsewhere(
    fresh ? undefined : latest.data?.turns,
    stream,
    latest.refetch,
    Math.max(latest.dataUpdatedAt, latest.errorUpdatedAt),
  );
  if (available === false)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        The assistant is unavailable in this deployment.
      </p>
    );
  const conversation = fresh ? null : latest.data;
  // Asked only once the conversation is read, so no question starts a second one beside it; a
  // failed read again of one already shown keeps it, and Ask with it.
  const ready = fresh || latest.data !== undefined;
  const unread = !ready && latest.isError;
  // A question whose answer was lost (the server restarted mid-answer) and is not in the
  // conversation goes back in the box with the server's sentence.
  const lost =
    stream.lost &&
    !conversation?.turns.some((t) => t.role === "person" && t.text === stream.lost?.asked)
      ? stream.lost
      : null;
  const ask = async (text: string) => {
    follow();
    const answer = await stream.ask(text, conversation?.id);
    if (answer) setFresh(false);
    return answer !== null;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section
        ref={scroller}
        aria-label="The conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by keyboard.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ol ref={turns} className="flex flex-col gap-6 p-4">
          {shownTurns(conversation?.turns, stream.following).map((t) => (
            <li key={t.id}>
              <TurnView turn={t} scope={scope} followed={stream.followed(t.id)} />
            </li>
          ))}
          {stream.following && (
            <li>
              <Followed following={stream.following} />
            </li>
          )}
          {unread && (
            <li>
              <LoadError
                what="The conversation"
                level={3}
                error={latest.error}
                retry={() => latest.refetch()}
                className="p-0 md:px-0"
              />
            </li>
          )}
          {ready && !conversation?.turns.length && !stream.following && (
            <li className="flex flex-col gap-3">
              <p className="text-sm text-pretty text-muted-foreground">{EMPTY_HINT[scope.kind]}</p>
              <Starters
                questions={startersFor(scope, read.data?.evaluation)}
                onPick={(question) => {
                  setText(question);
                  document.getElementById(boxId)?.focus();
                }}
              />
            </li>
          )}
        </ol>
      </section>
      {/* Claude's live region: said once as the answer starts and once as it ends (f-3). */}
      <p role="status" className="sr-only">
        {stream.following ? "The assistant is answering" : endingSaid(stream.ended)}
      </p>
      <Ask
        id={boxId}
        autoFocus={autoFocus}
        text={text}
        onText={setText}
        error={stream.error}
        lost={lost}
        following={stream.following !== null}
        ready={ready}
        onAsk={ask}
        onStop={stream.stop}
        onNew={conversation ? () => setFresh(true) : undefined}
      />
    </div>
  );
}

/**
 * Follows to its end an answer the conversation holds as still being worked that this tab does not
 * follow, asked in another tab or lost with this tab's stream, each answer once, never one this
 * tab already followed (quality F-1). One the server no longer follows, as one asked without its
 * stream or after a restart, is read again once its time is past, when the server says it failed.
 */
function useFollowElsewhere(
  turns: readonly Turn[] | undefined,
  stream: Pick<ReturnType<typeof useAskStream>, "followOnce" | "following">,
  readAgain: () => unknown,
  /** When the conversation was last read, or failed to be: the timer is set again after each. */
  readAt: number,
) {
  const elsewhere = workedElsewhere(turns, stream.following);
  const followElsewhere = useEffectEvent((turnId: string, asked: string) =>
    stream.followOnce(turnId, asked),
  );
  const [turnId, asked] = [elsewhere?.turnId, elsewhere?.asked ?? ""];
  useEffect(() => {
    if (turnId) followElsewhere(turnId, asked);
  }, [turnId, asked]);
  const at = readAgainAt(turns, readAt);
  const readAgainNow = useEffectEvent(() => readAgain());
  // Set again after each read, at least a while apart, so a browser whose clock runs behind the
  // server's, or a read that failed, still reads the answer's end.
  useEffect(() => {
    if (at === null) return;
    const timer = setTimeout(readAgainNow, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [at]);
}

/** What an empty conversation says it can do, worded for a case or a party's cases. */
const EMPTY_HINT: Record<Scope["kind"], string> = {
  case: "Ask what this case still needs, what a document says, or what was decided before. Answers cite what they rest on.",
  party:
    "Ask what these cases still need, what a document says, or what was decided before. Answers cite what they rest on.",
};

function YouAsked({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">You</p>
      <p className="text-sm text-pretty whitespace-pre-line">{text}</p>
    </div>
  );
}

/**
 * The stored turns, less the question and answer this tab follows, which `Followed` draws in their
 * place as they stream, so the turn is never drawn twice.
 */
function shownTurns(turns: readonly Turn[] | undefined, following: Following | null): Turn[] {
  if (!turns) return [];
  const at = following?.turnId ? turns.findIndex((t) => t.id === following.turnId) : -1;
  if (at < 0) return [...turns];
  return turns.filter((_, i) => i !== at && !(i === at - 1 && turns[i]?.role === "person"));
}

function TurnView({ turn, scope, followed }: { turn: Turn; scope: Scope; followed: boolean }) {
  // An answer still being worked, followed in another tab or lost with this one's stream: once
  // this tab could follow it no further, it says so, and shows the answer once it ends.
  if (turn.status === "running")
    return (
      <Answering
        work={turn.work_log.map((entry) => entry.sentence)}
        text={turn.text}
        note={
          followed
            ? "This answer is no longer being followed here. It shows here once it ends."
            : "The answer is still being worked."
        }
      />
    );
  if (turn.role === "assistant") return <AssistantAnswer turn={turn} scope={scope} />;
  return <YouAsked text={turn.text} />;
}

/** The turn being worked: the question, the reads so far, and the text so far, uncited. */
function Followed({ following }: { following: Following }) {
  return (
    <div className="flex flex-col gap-6">
      <YouAsked text={following.asked} />
      <Answering
        work={following.work}
        text={following.text}
        note={following.reconnecting ? "Reconnecting. The answer is still being worked." : null}
      />
    </div>
  );
}

/** An answer being worked: the reads so far and the text so far, uncited, with a note under it. */
function Answering({ work, text, note }: { work: string[]; text: string; note: string | null }) {
  return (
    <article className="flex flex-col gap-2" aria-label="The assistant is answering" aria-busy>
      <p className="text-xs font-medium text-muted-foreground">Assistant</p>
      {work.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {work.map((sentence, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the work so far only grows at its end, and two lines may read alike
              key={`${i}-${sentence}`}
            >
              {sentence}
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-pretty whitespace-pre-line">{text}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </article>
  );
}

/**
 * The questions offered before the first, labelled as suggestions: one press puts its words in the
 * box and focuses it, to send or change, as Copilot's prompts do; nothing is asked until Ask.
 */
function Starters({
  questions,
  onPick,
}: {
  questions: string[];
  onPick: (question: string) => void;
}) {
  return (
    // The room of three questions is kept from the first draw: the case's read may add the second
    // and third after "Summarize this case.", and nothing under the pointer moves (review N6).
    <ul
      aria-label="Suggested questions"
      className="flex min-h-27 flex-col items-start gap-1.5 pointer-coarse:min-h-36"
    >
      {questions.map((question) => (
        <li key={question} className="max-w-full">
          <Button
            type="button"
            variant="outline"
            size="sm"
            touch
            className="h-auto max-w-full py-1.5 text-left whitespace-normal"
            onClick={() => onPick(question)}
          >
            {question}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** The field to ask in, with Ask, and Stop while a turn is followed. */
function Ask({
  id,
  autoFocus,
  text,
  onText,
  error,
  lost,
  following,
  ready,
  onAsk,
  onStop,
  onNew,
}: {
  /** The box's id, which a suggested question focuses. */
  id: string;
  /** Focus the box as it shows, the pane just opened. */
  autoFocus: boolean;
  text: string;
  onText: Dispatch<SetStateAction<string>>;
  error: Error | null;
  lost: Lost | null;
  following: boolean;
  /** The conversation is read, so a question joins it. */
  ready: boolean;
  onAsk: (text: string) => Promise<boolean>;
  onStop: () => void;
  onNew: (() => void) | undefined;
}) {
  const online = useOnline();
  useEffect(() => {
    if (lost) onText((now) => now || lost.asked);
  }, [lost, onText]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || following || !ready) return;
    if (await onAsk(text)) onText("");
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t p-4">
      {error && <ErrorMessage error={error} />}
      {lost && !error && (
        <p role="alert" className="text-sm text-pretty text-muted-foreground">
          {lost.message} Your question is back in the box.
        </p>
      )}
      <TextareaField
        id={id}
        label="Ask the assistant"
        value={text}
        rows={2}
        autoFocus={autoFocus}
        description={
          <span className="[@media(pointer:coarse)_and_(hover:none)]:hidden">
            Enter to ask, Shift with Enter for a new line.
          </span>
        }
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event) => {
          // Enter asks, as Linear's agent composer and every chat box; Shift with Enter adds a
          // line, and Enter that ends an input method's word is the method's (daily walkthrough
          // D-18): Safari ends a composition with isComposing false and keyCode 229 (review S9).
          // On a touch screen with no keyboard, Enter adds a line and Ask sends, as Slack's
          // phone app does.
          if (event.key !== "Enter" || event.shiftKey || touchOnly()) return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          void submit(event);
        }}
      />
      <div className="flex items-center justify-between gap-2">
        {onNew && !following ? (
          <Button type="button" variant="ghost" size="sm" touch onClick={onNew}>
            New conversation
          </Button>
        ) : (
          <span />
        )}
        {following ? (
          <Button type="button" variant="outline" touch onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button
            type="submit"
            variant="brand"
            disabled={!online || !ready}
            focusableWhenDisabled
            touch
          >
            Ask
          </Button>
        )}
      </div>
    </form>
  );
}

/** A touch screen with no mouse or keyboard to hover with: a phone or a tablet on its own. */
const touchOnly = () =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse) and (hover: none)").matches;
