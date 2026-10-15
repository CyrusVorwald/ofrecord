import { Button } from "@ofrecord/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@ofrecord/ui/components/sheet";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import {
  latestConversation,
  type Scope,
  type Turn,
  useAsk,
  useAssistantAvailable,
} from "@/lib/assistant";
import { useOnline } from "@/lib/online";
import { AssistantAnswer } from "./assistant-answer";

/**
 * The assistant's panel (docs/client-architecture.md, The assistant), a side sheet over the case or
 * the party: the scope named at its head, the reader's newest conversation about it, and a field to
 * ask. It is the reader's alone. Unavailable in a deployment with no text completion, and says so.
 */
export function AssistantPanel({
  scope,
  title,
  projectSlug,
  open,
  onOpenChange,
}: {
  scope: Scope;
  /** What the head names: "Case 35", or the party's name. */
  title: string;
  projectSlug: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0 max-sm:w-full">
        <SheetHeader className="border-b">
          <SheetTitle>Ask about {title}</SheetTitle>
          <SheetDescription>
            It reads only what you can read here, and only you see this conversation.
          </SheetDescription>
        </SheetHeader>
        {open && <Conversation scope={scope} projectSlug={projectSlug} />}
      </SheetContent>
    </Sheet>
  );
}

/** The conversation and the field to ask in, once the deployment says it serves the assistant. */
export function Conversation({ scope, projectSlug }: { scope: Scope; projectSlug: string }) {
  const available = useAssistantAvailable();
  const latest = useQuery({ ...latestConversation(scope), enabled: available === true });
  const [fresh, setFresh] = useState(false);
  if (available === false)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        The assistant is unavailable in this deployment.
      </p>
    );
  const conversation = fresh ? null : latest.data;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ol className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
        {conversation?.turns.map((t) => (
          <li key={t.id}>
            <TurnView turn={t} scope={scope} projectSlug={projectSlug} />
          </li>
        ))}
        {!conversation?.turns.length && (
          <li className="text-sm text-pretty text-muted-foreground">
            Ask what this case still needs, what a document says, or what was decided before.
            Answers cite what they rest on.
          </li>
        )}
      </ol>
      <Ask
        scope={scope}
        conversationId={conversation?.id}
        onAsked={() => setFresh(false)}
        onNew={conversation ? () => setFresh(true) : undefined}
      />
    </div>
  );
}

function TurnView({ turn, scope, projectSlug }: { turn: Turn; scope: Scope; projectSlug: string }) {
  if (turn.role === "assistant")
    return <AssistantAnswer turn={turn} scope={scope} projectSlug={projectSlug} />;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">You</p>
      <p className="text-sm text-pretty whitespace-pre-line">{turn.text}</p>
    </div>
  );
}

/** The field to ask in: "Asking" until the server answers, never an answer shown before it. */
function Ask({
  scope,
  conversationId,
  onAsked,
  onNew,
}: {
  scope: Scope;
  conversationId: string | undefined;
  onAsked: () => void;
  onNew: (() => void) | undefined;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const ask = useAsk(scope);
  const online = useOnline();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || ask.isPending) return;
    ask.mutate(
      { text, conversationId },
      {
        onSuccess: () => {
          setText("");
          onAsked();
        },
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t p-4">
      {ask.error && <ErrorMessage error={ask.error} />}
      <TextareaField
        id={`${id}-ask`}
        label="Ask the assistant"
        problem={undefined}
        value={text}
        rows={2}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event);
        }}
      />
      <div className="flex items-center justify-between gap-2">
        {onNew ? (
          <Button type="button" variant="ghost" size="sm" touch onClick={onNew}>
            New conversation
          </Button>
        ) : (
          <span />
        )}
        <Button
          type="submit"
          variant="brand"
          disabled={ask.isPending || !online}
          focusableWhenDisabled
          aria-busy={ask.isPending || undefined}
          touch
        >
          {ask.isPending ? "Asking" : "Ask"}
        </Button>
      </div>
    </form>
  );
}

/** The header's control that opens the panel, where the deployment serves the assistant. */
export function AskButton({ onClick }: { onClick: () => void }) {
  const available = useAssistantAvailable();
  if (!available) return null;
  return (
    <Button variant="ghost" size="sm" touch onClick={onClick}>
      <SparklesIcon aria-hidden />
      Ask
    </Button>
  );
}
