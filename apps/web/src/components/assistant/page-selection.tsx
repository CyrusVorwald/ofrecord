import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import type { CursorBlock } from "@/components/pages/page-editor";
import { type Task, type Turn, useAsk, useAssistantAvailable } from "@/lib/assistant";
import { AssistantAnswer } from "./assistant-answer";

type Action = Extract<NonNullable<Task["task"]>, { kind: "page_selection" }>["action"];

/** Each action as the menu names it, and the words the reader's turn asks with. */
const actions: { action: Action; label: string; asks: string }[] = [
  { action: "shorten", label: "Shorten this", asks: "Shorten this part of the page." },
  {
    action: "draft_section",
    label: "Draft this section",
    asks: "Draft the section under this heading.",
  },
  {
    action: "find_citations",
    label: "Find what supports this",
    asks: "Find what in the case supports this part of the page.",
  },
];

/** What came of the last ask: a suggestion made, an answer to read, or why nothing came. */
type Result =
  | { kind: "suggested" }
  | { kind: "answer"; turn: Turn }
  | { kind: "nothing"; sentence: string };

function resultOf(action: Action, turn: Turn | undefined): Result {
  if (turn && action === "find_citations") return { kind: "answer", turn };
  if (turn?.drafts.some((d) => d.operation === "save-page-revision")) return { kind: "suggested" };
  const refused = turn?.work_log.find((e) => e.outcome === "refused");
  return { kind: "nothing", sentence: refused?.sentence ?? "The assistant suggested no change." };
}

/**
 * The assistant's actions on the part of a page the cursor is in (ADR 0016, section 3;
 * docs/client/pages.md, Pages and references): shorten it, draft the section under a
 * heading, or find what in the case supports it. Each asks `ask-assistant` with
 * `task: page_selection`; a change comes back as the reader's own suggestion Draft of the page,
 * listed with the page's suggestions for them to accept or discard, never saved for them. "Asking"
 * until the server answers; unsaved text is saved first, so the assistant reads what the reader sees,
 * and nothing is asked when that save does not land (the page says why).
 */
export function PageSelectionActions({
  at,
  selected,
  beforeAsk,
  onAnswered,
}: {
  at: { project_id: string; case_id: string; page_id: string };
  /** The block the cursor is in now, read when the menu opens. */
  selected: () => CursorBlock | null;
  /** Saves what waits; answers whether the page now holds the reader's text. */
  beforeAsk: () => Promise<boolean>;
  onAnswered: () => void;
}) {
  const available = useAssistantAvailable();
  const scope = { kind: "case" as const, project_id: at.project_id, case_id: at.case_id };
  const ask = useAsk(scope);
  const [block, setBlock] = useState<CursorBlock | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // Saving what waits before the ask, which the trigger says as it says the ask.
  const [preparing, setPreparing] = useState(false);
  if (!available) return null;
  const busy = preparing || ask.isPending;
  const run = async (a: (typeof actions)[number]) => {
    if (!block) return;
    setResult(null);
    setPreparing(true);
    const saved = await beforeAsk().finally(() => setPreparing(false));
    if (!saved) return;
    ask.mutate(
      {
        text: a.asks,
        task: { kind: "page_selection", page_id: at.page_id, block_id: block.id, action: a.action },
      },
      {
        onSuccess: (asked) => {
          setResult(resultOf(a.action, asked.turns.at(-1)));
          onAnswered();
        },
      },
    );
  };
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && setBlock(selected())}>
        <DropdownMenuTrigger
          disabled={busy}
          render={<Button touch size="sm" variant="ghost" aria-busy={busy || undefined} />}
        >
          <SparklesIcon aria-hidden />
          {/* Its icon alone on a phone, so the row of actions keeps to one line as saving starts.
              Named by what it does to the page, apart from the header's Ask (CP-9). */}
          <span className="max-md:sr-only">{busy ? "Suggesting" : "Suggest"}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          {actions.map((a) => (
            <DropdownMenuItem
              key={a.action}
              disabled={!block || (a.action === "draft_section" && !block.heading)}
              onClick={() => void run(a)}
            >
              {a.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {(ask.error || result) && (
        <div className="basis-full">
          {ask.error && <ErrorMessage error={ask.error} />}
          {result?.kind === "suggested" && (
            <p role="status" className="text-sm text-muted-foreground">
              The assistant suggested a change. It waits under Suggestions.
            </p>
          )}
          {result?.kind === "nothing" && (
            <p role="status" className="text-sm text-pretty text-muted-foreground">
              {result.sentence}
            </p>
          )}
          {result?.kind === "answer" && (
            <div className="flex flex-col gap-2 rounded-md border px-3 py-2">
              <AssistantAnswer turn={result.turn} scope={scope} />
              <Button
                touch
                size="sm"
                variant="ghost"
                className="self-start"
                onClick={() => setResult(null)}
              >
                Close
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
