import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import {
  type Following,
  type Lost,
  latestConversation,
  type Scope,
  type Turn,
  useAskStream,
  useAssistantAvailable,
} from "@/lib/assistant";
import { useOnline } from "@/lib/online";
import { AssistantAnswer } from "./assistant-answer";

/**
 * The reader's newest conversation about the scope and the field to ask in (docs/client-
 * architecture.md, The assistant). A question is followed as the server works it: the reads as
 * they happen and the text as it is written, labelled the assistant's and carrying no citation,
 * until the server has kept the turn, whose stored answer then takes its place with its citations,
 * coverage note, and Drafts. A dropped connection or a closed pane leaves the turn running, and the
 * page comes back to it; Stop ends it, and then nothing of it is kept.
 */
export function Conversation({ scope, projectSlug }: { scope: Scope; projectSlug: string }) {
  const available = useAssistantAvailable();
  const latest = useQuery({ ...latestConversation(scope), enabled: available === true });
  const [fresh, setFresh] = useState(false);
  const stream = useAskStream(scope);
  if (available === false)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        The assistant is unavailable in this deployment.
      </p>
    );
  const conversation = fresh ? null : latest.data;
  // A question whose answer was lost (the server restarted mid-answer) and is not in the
  // conversation goes back in the box with the server's sentence.
  const lost =
    stream.lost &&
    !conversation?.turns.some((t) => t.role === "person" && t.text === stream.lost?.asked)
      ? stream.lost
      : null;
  const ask = async (text: string) => {
    const answer = await stream.ask(text, conversation?.id);
    if (answer) setFresh(false);
    return answer !== null;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ol className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        {conversation?.turns.map((t) => (
          <li key={t.id}>
            <TurnView turn={t} scope={scope} projectSlug={projectSlug} />
          </li>
        ))}
        {stream.following && (
          <li>
            <Followed following={stream.following} />
          </li>
        )}
        {!conversation?.turns.length && !stream.following && (
          <li className="text-sm text-pretty text-muted-foreground">
            Ask what this case still needs, what a document says, or what was decided before.
            Answers cite what they rest on.
          </li>
        )}
      </ol>
      {/* Claude's live region: said once as the answer starts and once as it ends. */}
      <p role="status" className="sr-only">
        {stream.following ? "The assistant is answering" : ""}
      </p>
      <Ask
        error={stream.error}
        lost={lost}
        following={stream.following !== null}
        onAsk={ask}
        onStop={stream.stop}
        onNew={conversation ? () => setFresh(true) : undefined}
      />
    </div>
  );
}

function YouAsked({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">You</p>
      <p className="text-sm text-pretty whitespace-pre-line">{text}</p>
    </div>
  );
}

function TurnView({ turn, scope, projectSlug }: { turn: Turn; scope: Scope; projectSlug: string }) {
  if (turn.role === "assistant")
    return <AssistantAnswer turn={turn} scope={scope} projectSlug={projectSlug} />;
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
              <li key={`${i}-${sentence}`}>{sentence}</li>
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

/** The field to ask in, with Ask, and Stop while a turn is followed. */
function Ask({
  error,
  lost,
  following,
  onAsk,
  onStop,
  onNew,
}: {
  error: Error | null;
  lost: Lost | null;
  following: boolean;
  onAsk: (text: string) => Promise<boolean>;
  onStop: () => void;
  onNew: (() => void) | undefined;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const online = useOnline();
  useEffect(() => {
    if (lost) setText((now) => now || lost.asked);
  }, [lost]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || following) return;
    if (await onAsk(text)) setText("");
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
        id={`${id}-ask`}
        label="Ask the assistant"
        problem={undefined}
        value={text}
        rows={2}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit(event);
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
          <Button type="submit" variant="brand" disabled={!online} focusableWhenDisabled touch>
            Ask
          </Button>
        )}
      </div>
    </form>
  );
}
