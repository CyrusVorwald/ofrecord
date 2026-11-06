import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRested } from "@/hooks/use-rested";
import { apiFetch, type Output } from "./api";
import type { Body } from "./command";
import { uuidv7 } from "./ids";
import { keys } from "./keys";
import { useLatestAsk } from "./latest-ask";
import { LIVE_CHECKS_DELAY_MS } from "./live-checks";
import { useOnline } from "./online";
import { usePendingIndicator } from "./pending";

// The asks a Return carries (docs/client/checks.md, Checks; docs/assisted-submission.md,
// Return asks): the candidates, each ticked only by the reviewer, never by a suggestion.

type Answer = Output<"suggest-return-asks">;
type Candidate = Answer["candidates"][number];
type Ask = NonNullable<Body<"decide">["asks"]>[number];
type About = Candidate["about"];

/** A candidate's key: what it is about. */
export const candidateKey = (c: { about: About }) => JSON.stringify(c.about);

// The asks ticked for a requirement's Return, by case and requirement, each with the run that
// suggested it when it was suggested as it was ticked: shared by the Return's layer and the "Ask
// for this" beside a finding or a file, as GitHub keeps a review's pending comments.
type Ticked = ReadonlyMap<string, string | null>;
const ticked = new Map<string, Ticked>();
const listeners = new Set<() => void>();
const none: Ticked = new Map();
const placeOf = (caseId: string, requirementId: string) => `${caseId}:${requirementId}`;
function setTicked(place: string, next: Ticked) {
  if (next.size) ticked.set(place, next);
  else ticked.delete(place);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * Forgets every ask ticked anywhere, for each story. Ticks live in this tab's memory alone, so a
 * reload forgets them (GitHub keeps pending comments on its server; behind, review N6).
 */
export function forgetTickedAsks() {
  ticked.clear();
  for (const listener of listeners) listener();
}

/** The asks ticked on a requirement's Return, and the ways to change them. */
export function useTickedAsks(caseId: string, requirementId: string) {
  const place = placeOf(caseId, requirementId);
  const current = useSyncExternalStore(
    subscribe,
    () => ticked.get(place) ?? none,
    () => none,
  );
  return {
    keys: current,
    has: (key: string) => current.has(key),
    toggle: (key: string, run: string | null = null) => {
      const next = new Map(ticked.get(place) ?? none);
      if (next.has(key)) next.delete(key);
      else next.set(key, run);
      setTicked(place, next);
    },
    clear: () => setTicked(place, none),
  };
}

/**
 * The candidates a Return of `requirementId` by `outcome` may ask for, read with no reason, which
 * suggests nothing and records no run: read once while the decision shows a returning Outcome, so
 * its layer opens with every row in place and a finding or a file can say "Ask for this". Read again
 * as the case moves. Never retried, as every `suggest-return-asks` is a write of its own.
 */
function useReturnCandidates({
  projectId,
  caseId,
  requirementId,
  outcome,
  version,
  enabled,
}: {
  projectId: string;
  caseId: string;
  requirementId: string;
  outcome: string | undefined;
  version: number;
  enabled: boolean;
}) {
  const online = useOnline();
  return useQuery({
    queryKey: keys.returnCandidates(caseId, requirementId, outcome, version),
    queryFn: () =>
      apiFetch(
        "suggest-return-asks",
        {
          project_id: projectId,
          case_id: caseId,
          requirement_id: requirementId,
          outcome: outcome as string,
        },
        { idempotencyKey: uuidv7() },
      ),
    enabled: enabled && outcome !== undefined && online,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    // The rows stay while the case's next version is read, so nothing shown collapses.
    placeholderData: keepPreviousData,
  });
}

/**
 * The asks of a Return of `requirementId` (docs/client/checks.md, Checks). The
 * candidates are `useReturnCandidates`'s; while the Return's layer is open (`open`) and the reason
 * is not blank, `suggest-return-asks` is sent with it 400 ms after it last changed, each request a
 * write of its own, never retried, an answer older than the last applied dropped, and the newest
 * answer marks which candidates it suggests. A suggestion is never ticked for the reviewer: only
 * their own press ticks a row (`toggle`), in the layer or by "Ask for this" (`useTickedAsks`). The
 * reviewer's own asks are the lines of `kept.own`. `extra(outcome)` is what the decision sends.
 */
export function useReturnAsks({
  projectId,
  caseId,
  requirementId,
  version = 0,
  returning,
  open,
  reason,
  enabled,
  kept,
}: {
  projectId: string;
  caseId: string;
  requirementId: string;
  /** The case's version, which reads the candidates again as it moves. */
  version?: number;
  /** The Outcomes the reader may choose that return. */
  returning: string[];
  /** The returning Outcome whose layer is open, if any. */
  open: string | undefined;
  reason: string;
  /** Whether the process names asks on a return. */
  enabled: boolean;
  /** The reviewer's own asks, one a line, kept unsent by the caller. */
  kept: { own: string; setOwn: (own: string) => void };
}) {
  const outcome = returning.find((o) => o === open) ?? returning[0];
  const listed = useReturnCandidates({
    projectId,
    caseId,
    requirementId,
    outcome,
    version,
    enabled,
  });
  const online = useOnline();
  const { ask, pending: asking } = useLatestAsk("suggest-return-asks");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<unknown>(null);
  const mine = useTickedAsks(caseId, requirementId);
  const live = enabled && outcome !== undefined;
  const suggesting = live && open === outcome && reason.trim() !== "";
  const pending = usePendingIndicator(asking || listed.isFetching);
  // What is asked, the Outcome and the reason, once it has rested 400 ms with the layer open and
  // online: a change to either waits again.
  const asked = suggesting && online ? JSON.stringify([outcome, reason]) : null;
  const rested = useRested(asked, LIVE_CHECKS_DELAY_MS);
  // The last Outcome and reason asked about, so typing and coming back to them within 400 ms asks
  // nothing again; forgotten once nothing is asked (the layer shut, or offline), so reopening asks.
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (asked === null) last.current = null;
    if (rested === null || rested !== asked || rested === last.current) return;
    last.current = rested;
    // An ask settles, never fails: its failure is its answer.
    void ask({
      project_id: projectId,
      case_id: caseId,
      requirement_id: requirementId,
      outcome: outcome as string,
      rationale: reason,
    }).then(({ newest, answer, error }) => {
      if (!newest) return;
      if (answer) setAnswer(answer);
      setError(answer ? null : error);
    });
  }, [rested, asked, ask, reason, outcome, projectId, caseId, requirementId]);

  // The rows are the closed list, in its order; the newest answer for the reason only marks them.
  const base = listed.data?.candidates ?? [];
  const suggested = new Map(
    (suggesting ? (answer?.candidates ?? []) : []).flatMap((c) =>
      c.suggested && c.check_run_id ? [[candidateKey(c), c.check_run_id] as const] : [],
    ),
  );
  const rows = base.map((c) => ({
    key: candidateKey(c),
    text: c.text,
    suggested: suggested.has(candidateKey(c)),
    ticked: mine.has(candidateKey(c)),
  }));
  const own = kept.own.split("\n").filter((line) => line.trim() !== "");
  const asks: Ask[] = [
    ...base.flatMap((c): Ask[] => {
      const key = candidateKey(c);
      if (!mine.keys.has(key)) return [];
      const run = mine.keys.get(key);
      return [
        run
          ? { about: c.about, origin: "suggested", check_run_id: run }
          : { about: c.about, origin: "named" },
      ];
    }),
    ...own.map((text): Ask => ({ about: { other: true }, origin: "named", text: text.trim() })),
  ];
  return {
    live,
    pending,
    /** The server's line, once a reason asked for suggestions. */
    line: suggesting ? (answer?.line ?? null) : null,
    error: error ?? listed.error,
    rows,
    /** How many asks the Return carries: the rows ticked and the reviewer's own. */
    count: asks.length,
    toggle: (key: string) => mine.toggle(key, suggested.get(key) ?? null),
    own: kept.own,
    setOwn: kept.setOwn,
    /** Forgets every ask, once the decision is sent. */
    clear: () => {
      mine.clear();
      kept.setOwn("");
    },
    /** What a decision with `chosen` carries: the asks, for the returning Outcome. */
    extra: (chosen: string): { asks?: Ask[] } =>
      live && chosen === outcome && asks.length ? { asks } : {},
  };
}
export type ReturnAsksState = ReturnType<typeof useReturnAsks>;

/**
 * "Ask for this" beside a Check's finding or a file (GitHub's pending comments): whether the
 * candidates of the requirement's Return are read (`ready`), whether what it is about is among them,
 * whether it is ticked, and its toggle. Null where the reader returns nothing there or the process
 * names no asks, which is known at once, so the place for it is kept from the first render and its
 * arrival moves nothing (interaction standard ST-3).
 */
export function useAskFor(scope: {
  projectId: string;
  caseId: string;
  requirementId: string;
  version: number;
  returning: string | undefined;
  enabled: boolean;
}) {
  const listed = useReturnCandidates({ ...scope, outcome: scope.returning });
  const mine = useTickedAsks(scope.caseId, scope.requirementId);
  const keys = new Set((listed.data?.candidates ?? []).map(candidateKey));
  if (!scope.enabled || !scope.returning) return null;
  return {
    ready: listed.data !== undefined,
    can: (about: About) => keys.has(candidateKey({ about })),
    asked: (about: About) => mine.has(candidateKey({ about })),
    toggle: (about: About) => mine.toggle(candidateKey({ about })),
  };
}
export type AskFor = NonNullable<ReturnType<typeof useAskFor>>;
