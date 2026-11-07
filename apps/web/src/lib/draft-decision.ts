import { sameReviewedInput } from "@ofrecord/schemas/draft-input";
import { respan } from "@ofrecord/schemas/provenance";
import { notifyManager, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { DraftDetail } from "./act-drafts";
import { ApiError, apiFetch, type Input } from "./api";
import {
  type Body,
  type CommandRequest,
  commandInput,
  type Result,
  readAfter,
  retryInFlight,
  sendCommand,
  useCommand,
} from "./command";
import { uuidv7 } from "./ids";
import { keys } from "./keys";
import { useUnsentText } from "./unsent";

/** A decision another press beat: what the reader pressed, and the server's conflict and its changes. */
export interface LostRace {
  outcome: string;
  message: string;
  changes: string[];
}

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
 * One press's sending of a decision body, kept across a press again of the same body as
 * `useCommand` keeps its key, and ended by any answer the server stored. The reader's changes go
 * to the Draft first, under their own key and exactly as first asked: the request is hashed with
 * its key, and a Draft read again meanwhile would change the spans it carries. Once that is
 * answered, a press again sends only the Draft.
 */
interface Press {
  body: string;
  /** The reader's changes to keep on the Draft, or null when it holds what the panel shows. */
  update: Input<"update-draft"> | null;
  updateKey: string;
  sendKey: string;
  updated: boolean;
}

/** A refusal to keep the reader's changes: the Draft is closed, which no other decision did. */
const keepRefused = new WeakSet<ApiError>();

/**
 * How `update-draft` refuses a Draft no longer open (the service's drafts/operations.ts): after a
 * send whose answer was lost, the reader's own send closed it. Any other conflict is a race lost.
 */
const CLOSED = "This draft was already sent or discarded.";

/** What a press of `shown`, the decision as the panel shows it, keeps on `draft` first, if anything. */
function updateOf(
  draft: DraftDetail,
  shown: Record<string, unknown>,
): Input<"update-draft"> | null {
  // Compared as the server compares it, so what it holds as unchanged is sent as the drafter's.
  if (sameReviewedInput(shown, heldInput(draft))) return null;
  const before = draftedReason(draft);
  const spans = draft.provenance.find((p) => p.field === "rationale")?.spans ?? [];
  const after = String(shown.rationale ?? "");
  return {
    draft_id: draft.id,
    input: shown,
    provenance: after ? [{ field: "rationale", spans: respan(before, after, spans) }] : [],
  };
}

/**
 * Sends the Draft with `shown`, the decision as the panel shows it: the reader's changes kept on
 * the Draft first, with who wrote which part of the reason, then the send against the case's
 * version the panel showed, `base`, which reviews a stale Draft again (ADR 0013, section 5).
 *
 * A press again after a send whose answer was lost is safe because the server answers a sent Draft
 * whose input matches again as it was sent (drafts/send.ts, `ready`'s replay), with no feed
 * position; the send's key is not what makes it safe, since `send-draft` keeps no answer by key.
 */
const draftRequest =
  (
    press: Press,
    draftId: string,
    shown: Record<string, unknown>,
    base: number | undefined,
  ): CommandRequest =>
  async (onSyncId) => {
    const update = press.update;
    if (update && !press.updated) {
      await retryInFlight(() =>
        apiFetch("update-draft", update, { idempotencyKey: press.updateKey }),
      ).catch((error: unknown) => {
        if (error instanceof ApiError && error.code === "conflict" && error.message === CLOSED)
          keepRefused.add(error);
        throw error;
      });
      press.updated = true;
    }
    const sent = await apiFetch(
      "send-draft",
      { draft_id: draftId, input: shown, base_version: base ?? null },
      { idempotencyKey: press.sendKey, onSyncId },
    );
    return sent.result as Result;
  };

/**
 * The decision panel's command: `decide`, or, for the drafted Outcome of the Draft the panel opened
 * with, the Draft sent. Answers as `useCommand` does, so the panel reads one either way. Either is
 * sent against `version`, the case's as the panel shows it.
 */
export function useDecideOrDraft(
  scope: { projectId: string; caseId: string; version: number },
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
  const pressed = useRef<Press | null>(null);
  const drafted = useMutation({
    networkMode: "always",
    mutationFn: async ({ input }: { input: Input<"decide"> }) => {
      const shownDraft = draft as DraftDetail;
      const { expected_version: base, ...shown } = input as Input<"decide"> & {
        expected_version?: number;
      };
      const body = JSON.stringify(shown);
      if (pressed.current?.body !== body)
        pressed.current = {
          body,
          update: updateOf(shownDraft, shown),
          updateKey: uuidv7(),
          sendKey: uuidv7(),
          updated: false,
        };
      try {
        return await sendCommand(
          queryClient,
          draftRequest(pressed.current, shownDraft.id, shown, base),
          input.case_id,
        );
      } finally {
        void queryClient.invalidateQueries({ queryKey: keys.lists("drafts") });
        void queryClient.invalidateQueries({ queryKey: keys.draft(shownDraft.id) });
      }
    },
    onError: (error, { input }) => {
      // The reader's own earlier send closed the Draft: the server's sentence says so, and no other
      // decision beat them.
      if (error instanceof ApiError && !keepRefused.has(error)) onRefused(error, input);
      // Every answer the server stored ends the press, as `useCommand`'s key ends.
      if (!(error instanceof ApiError) || error.code === "network") return;
      if (error.status < 500 && error.code !== "in_flight" && error.code !== "unreadable")
        pressed.current = null;
    },
    onSuccess: async (sent) => {
      pressed.current = null;
      void readAfter(queryClient, [sent]);
      await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    },
  });
  const shown = via === "draft" ? drafted : undefined;
  return {
    send: (body: Body<"decide">) => {
      if (!draft || body.outcome !== draftedOutcome(draft)) {
        setVia("plain");
        return plain.send(body);
      }
      setVia("draft");
      const input = commandInput("decide", body, scope);
      return drafted
        .mutateAsync({ input })
        .then(({ result }) => result)
        .catch(() => null);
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
