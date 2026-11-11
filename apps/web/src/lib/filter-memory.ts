import type { QueryFilter } from "@ofrecord/schemas/query";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";
import { type CasesSearch, sameTree, treeOf, type View, viewKeyOf, withTree } from "./case-list";
import { rememberedFilter, useRememberedFilter } from "./display";
import { forgetOnSignOut } from "./remembered";

// A reader's last filter of a list (docs/client/lists.md, Filter memory), as Linear brings
// a view's last filter back when its plain address is opened again: kept on the server, theirs
// alone (DECISIONS.md: no browser storage for state). Clear filters goes back to the View's own,
// which forgets it.

/**
 * The search to show on arriving at a View with its reader's remembered filter, or null. Arriving
 * at its plain address, its own filter with no search or instant, brings the remembered one back;
 * any other arrival, a link, leaves it as it is.
 */
export function restoreStep(
  search: CasesSearch,
  view: View,
  remembered: QueryFilter | null,
): CasesSearch | null {
  const own = treeOf(view.search);
  const plain = sameTree(treeOf(search), own);
  // A link that names a search or an instant is taken as it is.
  const bare = !search.q && !search.as_of;
  return plain && bare && remembered && !sameTree(remembered, own)
    ? withTree(search, remembered)
    : null;
}

/**
 * The filter to remember once the reader changed the one shown on the same View, or undefined
 * when it is the one remembered already: the filter shown, or null for the View's own, which
 * forgets it. Every filter cleared is remembered as no condition at all.
 */
export function rememberStep(
  search: CasesSearch,
  view: View,
  remembered: QueryFilter | null,
): QueryFilter | null | undefined {
  const shown = treeOf(search);
  const wanted = sameTree(shown, treeOf(view.search)) ? null : (shown ?? { and: [] });
  const same =
    wanted === null ? remembered === null : remembered !== null && sameTree(wanted, remembered);
  return same ? undefined : wanted;
}

/** The View each Project's case list last showed in this tab, which a switch on the page leaves. */
const lastShown = new Map<string, string>();
forgetOnSignOut(() => lastShown.clear());

/**
 * The search the case list's loader shows in place of `search`, or null: the remembered filter
 * brought back on arriving at a View, before the list is read, so the unfiltered list never shows
 * first. Entering the page is always an arrival; on the page, a View other than the one it last
 * showed is (a tab, the palette, a favorite), and a filter changed on the same View is not. A
 * remembered filter that changed on another page of the reader's changes nothing shown here.
 */
export function restoreOnArrival(
  queryClient: QueryClient,
  projectId: string,
  search: CasesSearch,
  view: View,
  cause: "enter" | "stay",
): CasesSearch | null {
  const key = viewKeyOf(view);
  const arriving = cause === "enter" || lastShown.get(projectId) !== key;
  lastShown.set(projectId, key);
  return arriving ? restoreStep(search, view, rememberedFilter(queryClient, projectId, key)) : null;
}

/**
 * Remembers each filter the reader shows on the list's View after arriving: one chosen in the
 * filter bar, cleared from the empty list or the hidden rows' notice, or reached by Back. The
 * loader brings it back (`restoreOnArrival`).
 */
export function useFilterMemory(projectId: string, view: View, search: CasesSearch) {
  const { remembered, remember } = useRememberedFilter(projectId, view);
  const key = viewKeyOf(view);
  const shownKey = JSON.stringify(treeOf(search) ?? null);
  // The View and filter last shown, read and written in the effect alone.
  const last = useRef<{ key: string; shown: string } | null>(null);
  // `remember` and the search are new each render; the View's key and the filter shown say when.
  const take = useEffectEvent(() => {
    const filter = rememberStep(search, view, remembered);
    if (filter !== undefined) remember(filter);
  });
  useEffect(() => {
    const was = last.current;
    last.current = { key, shown: shownKey };
    if (was?.key === key && was.shown !== shownKey) take();
  }, [key, shownKey]);
}
