import type { QueryFilter } from "@ofrecord/schemas/query";
import { useEffect, useEffectEvent, useRef } from "react";
import { type CasesSearch, sameTree, treeOf, type View, viewKeyOf, withTree } from "./case-list";
import { useRememberedFilter } from "./display";

// A reader's last filter of a list (docs/client/lists.md, Filter memory), as Linear brings
// a view's last filter back when its plain address is opened again: kept on the server, theirs
// alone (DECISIONS.md: no browser storage for state). Clear filters goes back to the View's own,
// which forgets it.

/** What a list's filter asks of the memory: bring the remembered one back, or remember another. */
export type MemoryStep =
  | { kind: "restore"; search: CasesSearch }
  | { kind: "remember"; filter: QueryFilter | null }
  | { kind: "none" };

/**
 * The step a list takes with its reader's remembered filter. Arriving at a View's plain address,
 * its own filter with no search or instant, brings the remembered one back, once a visit; any
 * other arrival, a link, leaves it as it is. A filter the reader then chooses (`chosen`: the one
 * shown changed) is the one to remember, and the View's own forgets it. A remembered filter that
 * changed on another page of theirs changes nothing shown here.
 */
export function memoryStep(
  search: CasesSearch,
  view: View,
  remembered: QueryFilter | null,
  moment: { arriving: boolean; chosen: boolean },
): MemoryStep {
  const shown = treeOf(search);
  const own = treeOf(view.search);
  const plain = sameTree(shown, own);
  // A link that names a search or an instant is taken as it is.
  const bare = !search.q && !search.as_of;
  if (moment.arriving)
    return plain && bare && remembered && !sameTree(remembered, own)
      ? { kind: "restore", search: withTree(search, remembered) }
      : { kind: "none" };
  if (!moment.chosen) return { kind: "none" };
  const wanted = plain ? null : (shown ?? { and: [] });
  if (wanted === null ? remembered === null : remembered !== null && sameTree(wanted, remembered))
    return { kind: "none" };
  return { kind: "remember", filter: wanted };
}

/**
 * Keeps the reader's last filter of the list shown: brings it back when they arrive at the View's
 * plain address, and remembers each filter they choose after.
 */
export function useFilterMemory(
  projectId: string,
  view: View,
  search: CasesSearch,
  go: (next: CasesSearch, options?: { replace?: boolean }) => void,
) {
  const { remembered, remember } = useRememberedFilter(projectId, view);
  // The list the reader arrived at, a new one being a new arrival, and the filter last shown.
  const arrived = useRef<string | null>(null);
  const lastShown = useRef<string | null>(null);
  const key = viewKeyOf(view);
  const shownKey = JSON.stringify(treeOf(search) ?? null);
  const step = memoryStep(search, view, remembered, {
    arriving: arrived.current !== key,
    chosen: lastShown.current !== null && lastShown.current !== shownKey,
  });
  const plan = JSON.stringify(step);
  // `remember` and `go` are new each render; the step says everything that matters.
  const take = useEffectEvent((now: MemoryStep) => {
    if (now.kind === "restore") go(now.search, { replace: true });
    else if (now.kind === "remember") remember(now.filter);
  });
  useEffect(() => {
    arrived.current = key;
    lastShown.current = shownKey;
    take(JSON.parse(plan) as MemoryStep);
  }, [plan, key, shownKey]);
}
