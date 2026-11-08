import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import {
  type Dispatch,
  type FormEvent,
  type SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ErrorMessage, LoadError } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import {
  type Following,
  type Lost,
  latestConversation,
  type Scope,
  startersFor,
  type Turn,
  useAskStream,
  useAssistantAvailable,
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
 * which the conversation then shows, with no word of a dropped connection. An empty conversation,
 * once read, offers two or three questions from the case as it stands, which fill the box and send
 * nothing (CMP-11); while it is still being read, nothing says it is empty. A conversation that
 * could not be read says so, with Try again, and Ask waits until it is read.
 */
export function Conversation({ scope, autoFocus = false }: { scope: Scope; autoFocus?: boolean }) {
  const available = useAssistantAvailable();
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
  const stream = useAskStream(scope);
  // The answer's end is followed while the reader is at the end (f-2), and again from each ask.
  const scroller = useRef<HTMLElement>(null);
  const turns = useRef<HTMLOListElement>(null);
  const { follow } = useStickToBottom(scroller, turns);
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
          {conversation?.turns.map((t) => (
            <li key={t.id}>
              <TurnView turn={t} scope={scope} />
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
      {/* Claude's live region: said once as the answer starts and once as it ends. */}
      <p role="status" className="sr-only">
        {stream.following ? "The assistant is answering" : ""}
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

function TurnView({ turn, scope }: { turn: Turn; scope: Scope }) {
  if (turn.role === "assistant") return <AssistantAnswer turn={turn} scope={scope} />;
  return <YouAsked text={turn.text} />;
}

/** The turn being worked: the question, the reads so far, and the text so far, uncited. */
function Followed({ following }: { following: Following }) {
  return (
    <div className="flex flex-col gap-6">
      <YouAsked text={following.asked} />
      <article className="flex flex-col gap-2" aria-label="The assistant is answering" aria-busy>
        <p className="text-xs font-medium text-muted-foreground">Assistant</p>
        {following.work.length > 0 && (
          <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            {following.work.map((sentence, i) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: the work so far only grows at its end, and two lines may read alike
                key={`${i}-${sentence}`}
              >
                {sentence}
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-pretty whitespace-pre-line">{following.text}</p>
        {following.reconnecting && (
          <p className="text-xs text-muted-foreground">
            Reconnecting. The answer is still being worked.
          </p>
        )}
      </article>
    </div>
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
