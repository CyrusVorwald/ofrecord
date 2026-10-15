import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { uuidv7 } from "./ids";
import { keys } from "./keys";

// The assistant (ADR 0013, section 2; docs/client-architecture.md, The assistant): asked from the
// reader's own page, answered by the server, which reads and acts as the reader. Nothing here is
// optimistic: a question shows as asked only once the server answered it, with "Asking" until then.

type Asked = Output<"ask-assistant">;
export type Turn = Asked["turns"][number];
export type Citation = Turn["citations"][number];
export type CitedSource = Citation["sources"][number];
export type Scope =
  | { kind: "case"; project_id: string; case_id: string }
  | { kind: "party"; record_id: string };

/** Whether this deployment serves the assistant: a text completion adapter is selected. */
const metaOptions = () =>
  queryOptions({
    queryKey: keys.meta(),
    queryFn: ({ signal }) => apiFetch("get-meta", {}, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });
export const useAssistantAvailable = () =>
  useQuery({ ...metaOptions(), select: (m) => m.features.assistant }).data;

const scopeParams = (scope: Scope) =>
  scope.kind === "case" ? { case_id: scope.case_id } : { record_id: scope.record_id };

/** The reader's newest conversation about the scope, with its turns, or none yet. */
export const latestConversation = (scope: Scope) =>
  queryOptions({
    queryKey: keys.conversations(scopeParams(scope)),
    queryFn: async ({ signal }) => {
      const listed = await apiFetch(
        "list-conversations",
        { ...scopeParams(scope), limit: 1 },
        { signal },
      );
      const newest = listed.items[0];
      return newest
        ? apiFetch("get-conversation", { conversation_id: newest.id }, { signal })
        : null;
    },
  });

/** The fields `ask-assistant` takes beside the words: a fixed task and what it is about. */
export type Task = Pick<
  Input<"ask-assistant">,
  "task" | "requirement_id" | "outcome" | "page_id" | "block_id" | "action"
>;

/**
 * Asks the assistant in the scope's conversation, or a new one; once answered, the conversation
 * is read again and the reader's Drafts, which the turn may have made, are listed again.
 */
export function useAsk(scope: Scope) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ask: { text: string; conversationId?: string | undefined } & Task) => {
      const { text, conversationId, ...task } = ask;
      const where =
        conversationId !== undefined
          ? { conversation_id: conversationId }
          : scope.kind === "case"
            ? { scope_kind: "case" as const, project_id: scope.project_id, case_id: scope.case_id }
            : { scope_kind: "party" as const, record_id: scope.record_id };
      return apiFetch("ask-assistant", { ...where, ...task, text }, { idempotencyKey: uuidv7() });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.conversations(scopeParams(scope)) }),
        queryClient.invalidateQueries({ queryKey: keys.everyDraft() }),
      ]);
    },
  });
}

/** A run of the answer's text, cited by the citation at `citation` or by none. */
export interface Segment {
  text: string;
  citation: number | null;
}

/**
 * The answer's text cut at its citations' spans, in order, each cited run numbered by its
 * citation; spans that overlap or fall outside the text are left uncited, never moved.
 */
export function segmentsOf(
  text: string,
  citations: readonly Pick<Citation, "start" | "end">[],
): Segment[] {
  const order = citations
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.start >= 0 && c.end <= text.length && c.end > c.start)
    .sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let at = 0;
  for (const c of order) {
    if (c.start < at) continue;
    if (c.start > at) out.push({ text: text.slice(at, c.start), citation: null });
    out.push({ text: text.slice(c.start, c.end), citation: c.index });
    at = c.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), citation: null });
  return out;
}

/** "Worked for 8 seconds", "Worked for 1 second", or "Worked for under a second". */
export function workedFor(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "Worked for under a second";
  if (seconds < 120) return `Worked for ${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  return `Worked for ${Math.round(seconds / 60)} minutes`;
}

/** What a citation's source is, in the words its card shows. */
export const sourceKinds: Record<CitedSource["kind"], string> = {
  case: "Case",
  requirement: "Requirement",
  decision: "Decision",
  evidence: "Evidence",
  document_version: "Document version",
  comment: "Comment",
  history: "History entry",
  policy_version: "Policy version",
  record: "Record",
  page_block: "Page",
};

/**
 * Where a source opens on its case page: the history, the evidence, or the case itself, with the
 * tab that holds it; null when it is of no case, which reads "Source unavailable".
 */
export function sourceSearch(source: CitedSource): { tab?: "evidence" | "history" } | null {
  if (!source.case_id) return null;
  if (source.kind === "history") return { tab: "history" };
  if (source.kind === "evidence" || source.kind === "document_version") return { tab: "evidence" };
  return {};
}
