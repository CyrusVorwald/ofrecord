import { sameReviewedInput } from "@ofrecord/schemas/draft-input";
import { respan } from "@ofrecord/schemas/provenance";
import {
  notifyManager,
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import type { DraftDetail } from "./act-drafts";
import { ApiError, apiFetch, type Input } from "./api";
import { writeCaseDetail } from "./case";
import {
  type Body,
  commandInput,
  type Result,
  readAfter,
  readRefused,
  useCommand,
} from "./command";
import { uuidv7 } from "./ids";
import { keys } from "./keys";

/** A decision another press beat: what the reader pressed, and the server's conflict and its changes. */
export interface LostRace {
  outcome: string;
  message: string;
  changes: string[];
}

import { useUnsentText } from "./unsent";

// A decision drafted for the reader, sent from the case's own decision panel (P-A4; ADR 0013,
// section 5): the panel the reader decides from every day, prefilled, its conditions and evidence
// above it, as Linear opens a draft in the issue's own composer. Pressing the drafted Outcome sends
// the Draft as the reader, with the reason as they left it, so the record names the Draft and who
// wrote which words; any other Outcome is the reader's own decision, which sets the Draft aside.

/** The decide input a Draft holds now: the drafter's, under the reader's edits. */
const heldInput = (draft: DraftDetail) =>
  (draft.amended_input ?? draft.input) as Record<string, unknown>;

/** The Outcome a decide Draft proposes, and its reason, as the panel prefills them. */
export const draftedOutcome = (draft: DraftDetail): string =>
  String(heldInput(draft).outcome ?? "");
const draftedReason = (draft: DraftDetail): string => String(heldInput(draft).rationale ?? "");

/**
 * Sends the Draft with `input`, the decision as the panel shows it: the reader's changes kept on
 * the Draft first, with who wrote which part of the reason, then the send against the case's
 * version the panel showed, which reviews a stale Draft again (ADR 0013, section 5). The case it
 * answers goes into the cache as any command's does; a refusal reads the case again.
 */
async function sendDrafted(
  queryClient: QueryClient,
  draft: DraftDetail,
  input: Input<"decide">,
  key: string,
): Promise<Result> {
  const { expected_version: base, ...shown } = input as Input<"decide"> & {
    expected_version?: number;
  };
  try {
    // Compared as the server compares it, so what it holds as unchanged is sent as the drafter's.
    if (!sameReviewedInput(shown, heldInput(draft))) {
      const before = draftedReason(draft);
      const spans = draft.provenance.find((p) => p.field === "rationale")?.spans ?? [];
      const after = String(shown.rationale ?? "");
      await apiFetch("update-draft", {
        draft_id: draft.id,
        input: shown,
        provenance: after ? [{ field: "rationale", spans: respan(before, after, spans) }] : [],
      });
    }
    const sent = await apiFetch(
      "send-draft",
      { draft_id: draft.id, input: shown, base_version: base ?? null },
      { idempotencyKey: key },
    );
    const result = sent.result as Result;
    queryClient.removeQueries({ queryKey: keys.casePreviews(result.case.id) });
    await writeCaseDetail(queryClient, result);
    return result;
  } catch (error) {
    if (error instanceof ApiError && error.code !== "network")
      await readRefused(queryClient, error, input.case_id);
    throw error;
  } finally {
    void queryClient.invalidateQueries({ queryKey: keys.lists("drafts") });
    void queryClient.invalidateQueries({ queryKey: keys.draft(draft.id) });
  }
}

/**
 * The decision panel's command: `decide`, or, for the drafted Outcome of the Draft the panel opened
 * with, the Draft sent. Answers as `useCommand` does, so the panel reads one either way.
 */
export function useDecideOrDraft(
  scope: { projectId: string; caseId: string },
  draft: DraftDetail | undefined,
  onLost?: (lost: LostRace) => void,
) {
  const queryClient = useQueryClient();
  // A press another decision beat is told even after the case it brings back unmounts the panel.
  const onRefused = (error: ApiError, input: { outcome?: unknown }) => {
    if (error.code === "conflict")
      onLost?.({
        outcome: String(input.outcome ?? ""),
        message: error.message,
        changes: error.changes ?? [],
      });
  };
  const plain = useCommand("decide", { ...scope, onRefused });
  const [via, setVia] = useState<"plain" | "draft">("plain");
  const drafted = useMutation({
    networkMode: "always",
    mutationFn: ({ input, key }: { input: Input<"decide">; key: string }) =>
      sendDrafted(queryClient, draft as DraftDetail, input, key),
    onError: (error, { input }) => {
      if (error instanceof ApiError) onRefused(error, input);
    },
    onSuccess: async (result) => {
      void readAfter(queryClient, [{ result, echoed: Promise.resolve(false) }]);
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    },
  });
  const shown = via === "draft" ? drafted : undefined;
  return {
    send: (body: Body<"decide">, options: { expectedVersion?: number } = {}) => {
      if (!draft || body.outcome !== draftedOutcome(draft)) {
        setVia("plain");
        return plain.send(body, options);
      }
      setVia("draft");
      const input = commandInput(body, { ...scope, ...options });
      return drafted.mutateAsync({ input, key: uuidv7() }).catch(() => null);
    },
    isPending: plain.isPending || drafted.isPending,
    /** Whether the last press sent the Draft itself, not the reader's own decision. */
    viaDraft: via === "draft",
    isSuccess: shown ? drafted.isSuccess : plain.isSuccess,
    error: shown ? drafted.error : plain.error,
    sent: shown ? drafted.variables?.input : plain.sent,
    reset: () => {
      plain.reset();
      drafted.reset();
    },
  };
}

/**
 * The panel's reason: kept unsent on the server for the reader alone, or, opened with a Draft, the
 * Draft's own reason, which the Draft keeps once sent, so nothing else holds it.
 */
export function useDecisionReason(
  caseId: string,
  requirementId: string,
  draft: DraftDetail | undefined,
) {
  const unsent = useUnsentText(draft ? undefined : { case_id: caseId }, `reason:${requirementId}`);
  const [text, setText] = useState(() => (draft ? draftedReason(draft) : ""));
  if (!draft) return unsent;
  return { text, keep: setText, clear: () => setText("") };
}
