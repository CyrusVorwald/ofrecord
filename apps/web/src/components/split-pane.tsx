import type { CaseDetail } from "@ofrecord/schemas";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { hashKey, type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import { HEADING_FACTS } from "@/components/case/case-view";
import { DECISION, focusDecision } from "@/components/case/decision-panel";
import { REQUIREMENT_HEADING } from "@/components/case/requirement-detail";
import { type Fact, Facts } from "@/components/facts";
import { caseOptions } from "@/lib/case";
import { focusShown, keepInView } from "@/lib/focus";

// What My work's pane and the Inbox's pane share: the case read once a row has stayed chosen, focus
// on its requirement, its heading, and its decision kept in view.

/** How long a row stays chosen before its case is read and its decision shown, so keys pressed in a run read none of the rows passed. */
const SETTLE_MS = 150;

/**
 * A pane's case: as the cache holds it, heard without asking; `settled` once it has stayed shown
 * `SETTLE_MS`, when the pane reads it (`Read`) and shows its decision.
 */
export function useSettledCase(projectId: string, caseId: string) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const later = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(later);
  }, []);
  const options = caseOptions(projectId, caseId);
  const queryClient = useQueryClient();
  // Read again by Try again; a failure shows from the cache as the first one did.
  const retry = () => queryClient.fetchQuery(options).catch(() => {});
  return { settled, options, retry, state: useCachedState<CaseDetail>(options.queryKey) };
}

/**
 * Once the case is `shown` and `focusTurn` asks, puts focus on the requirement's name, never on a
 * decision control, so an Enter that opened the row presses nothing more; `"decide"`, asked by D
 * alone (DECIDE_KEY), puts it on the decision. Then calls `onFocused`.
 */
export function useFocusTurn(focusTurn: boolean | "decide", shown: boolean, onFocused: () => void) {
  useEffect(() => {
    if (!focusTurn || !shown) return;
    onFocused();
    if (focusTurn === "decide" && document.getElementById(DECISION)) focusDecision();
    else focusShown(document.getElementById(REQUIREMENT_HEADING));
  }, [focusTurn, shown, onFocused]);
}

/** A pane's case title, then its heading's facts, or their outline while it is read. */
export function PaneHeading({ title, detail }: { title: string; detail: CaseDetail | undefined }) {
  return (
    <>
      <p className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">{title}</p>
      {detail ? (
        <Facts
          facts={detail.facts
            .slice(0, HEADING_FACTS)
            .map((fact): Fact => [fact.label, fact.text, { source: fact.source }])}
        />
      ) : (
        <PaneSkeleton />
      )}
    </>
  );
}

/** Reads `options` while shown, and cancels the read when no longer shown before it answers. */
export function Read({ options }: { options: ReturnType<typeof caseOptions> }) {
  useQuery(options);
  return null;
}

/**
 * A query's state as the cache holds it, heard without asking for it: only its own changes, so a
 * query another component adds while rendering, as a decision's dry run, updates nothing here.
 */
function useCachedState<T>(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const hash = hashKey(queryKey);
  return useSyncExternalStore(
    (onChange) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) onChange();
      }),
    () => queryClient.getQueryState<T>(queryKey),
    () => undefined,
  );
}

/**
 * Once the case is `shown`, scrolls its decision into view, as Linear's pane lands on what the row
 * is about; and again as the case's later parts, its comments, arrive above it, for a moment or
 * until the reader scrolls, types, or presses there themselves.
 */
export function useDecisionInView(shown: boolean, section: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const decision = document.getElementById(DECISION);
    const body = section.current;
    if (!shown || !decision || !body) return;
    return keepInView(decision, body);
  }, [shown, section]);
}

function PaneSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <Skeleton className="h-5 w-3/4" />
      <div className="grid grid-cols-2 gap-x-6 gap-y-3">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
      </div>
      <Skeleton className="mt-4 h-6 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}
