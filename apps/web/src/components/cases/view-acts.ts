import type { ViewRow } from "@ofrecord/schemas";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import {
  builtInViews,
  type CasesSearch,
  type ListDisplay,
  openView,
  sameList,
  searchOf,
  treeOf,
  type View,
  viewFrom,
  viewOf,
} from "@/lib/case-list";
import { useRememberedFilter } from "@/lib/display";
import { useFocusOn } from "@/lib/focus";
import { uuidv7 } from "@/lib/ids";
import { useSession } from "@/lib/session";
import { say } from "@/lib/toasts";
import {
  pendingRow,
  useConfirmedViewWrites,
  useViewRows,
  useViewWrites,
  viewList,
} from "@/lib/views";
import { useShown } from "@/lib/writes";

export const VIEW_SELECT = "view-select";
export const tabId = (viewId: string) => `view-tab-${viewId}`;

type Go = (next: CasesSearch, options?: { replace?: boolean }) => void;

export interface ViewActsOptions {
  projectId: string;
  /** The Project's name, which sharing names. */
  projectName: string;
  search: CasesSearch;
  go: Go;
  /** How the list shows now, which a View saved from it keeps as its default. */
  display?: ListDisplay | undefined;
  /** On a phone the Views are a select, which takes focus where a tab would. */
  phone: boolean;
}

/**
 * What the views bar does, and the View the list shows: saving, sharing, renaming and deleting,
 * each by its write class (RL-8; review B1, S2). A View private to its owner is soft data, changed
 * at once with Undo. Who sees one waits for the server with no Undo: a View saved shared, Visible
 * to, and deleting a shared View, since the server then removes other people's favourites,
 * subscriptions and pins, which nothing brings back.
 */
export function useViewActs({
  projectId,
  projectName,
  search,
  go,
  display,
  phone,
}: ViewActsOptions) {
  const queryClient = useQueryClient();
  const session = useSession();
  const rows = useViewRows(useSuspenseQuery(viewList(projectId)).data.items, projectId);
  const focusOn = useFocusOn();
  // A delete's Undo, pressed while the list is still shown, opens the View made again.
  const shown = useShown();
  /** Puts focus on the View's tab, or on a phone the select, once the bar shows it. */
  const settle = (id: string) => focusOn(phone ? VIEW_SELECT : tabId(id));
  const writes = useViewWrites(projectId, session, (restored) => {
    if (!shown.current) return;
    go(openView(restored.id, searchOf(restored)), { replace: true });
    settle(restored.id);
  });
  const confirmed = useConfirmedViewWrites(projectId);
  // A View being created is the list's at once: its write's cache patch waits on any write before
  // it in the scope, and lands a render after the press even when none is.
  const creating = writes.create.isPending ? writes.create.variables?.input : undefined;
  const saved = [
    ...rows,
    ...(creating && !rows.some((r) => r.id === creating.id)
      ? [pendingRow(creating, projectId, session)]
      : []),
  ];
  const current = viewFrom(search, saved);
  // A link to a View the reader cannot read: someone's private View, or one deleted (RL-8c).
  const unknown =
    search.view !== undefined &&
    !builtInViews.some((v) => v.id === search.view) &&
    !saved.some((v) => v.id === search.view);
  // What the reader last filtered the View they save from by, which the new View now holds.
  const source = useRememberedFilter(projectId, current);
  const all = [writes.create, writes.update, writes.remove, ...Object.values(confirmed)];
  const clear = () => {
    for (const write of all) write.reset();
  };
  const update = (
    view: ViewRow,
    change: { definition?: ViewRow["definition"]; process_id?: string | null; name?: string },
  ) => {
    clear();
    writes.update.mutate({
      project_id: projectId,
      view_id: view.id,
      expected_updated_at: view.updated_at,
      ...change,
    });
  };
  const saveAsNew = (name: string, shared: boolean) => {
    const id = uuidv7();
    const before = search;
    const { process_id, definition } = viewOf(search, display);
    const input = {
      project_id: projectId,
      id,
      name,
      definition,
      ...(process_id ? { process_id } : {}),
    };
    const { view: _view, ...list } = search;
    const opened = () => {
      // The View saved from goes back to its own filter, so it is no longer marked changed
      // (RL-8a). A link to a View the reader cannot read has no View of theirs to tidy (S10).
      if (!unknown && source.remembered !== null) source.remember(null);
      go({ view: id, ...list }, { replace: true });
      settle(id);
    };
    clear();
    if (shared)
      return confirmed.create.mutateAsync({ ...input, is_shared: true }).then(() => {
        say(`Saved view ${name}, shared with everyone in ${projectName}`);
        if (shown.current) opened();
      });
    writes.create.mutate(input, { onError: () => go(before, { replace: true }) });
    opened();
    return undefined;
  };
  /**
   * Shares a View with the Project, or makes it private once its confirmation was answered: the
   * server's answer shows it, and there is no Undo, since making it private removed other
   * people's favourites, subscriptions and pins (review B1). Answers once the server has.
   */
  const share = (view: ViewRow, shared: boolean) => {
    clear();
    return confirmed.share
      .mutateAsync({ project_id: projectId, view_id: view.id, is_shared: shared })
      .then(() =>
        say(
          shared
            ? `Shared ${view.name} with everyone in ${projectName}`
            : `Made ${view.name} private`,
        ),
      );
  };
  /** Goes to Active, the list's first View, its tab taking focus. */
  const leave = () => {
    const first = builtInViews[0] as View;
    go(openView(first.id, first.search), { replace: true });
    settle(first.id);
  };
  /** Deletes a private View no one follows: at once, with Undo, which makes it again whole. */
  const remove = (view: ViewRow) => {
    const before = search;
    clear();
    writes.remove.mutate(
      { project_id: projectId, view_id: view.id },
      { onError: () => go(before, { replace: true }) },
    );
    leave();
  };
  /**
   * Deletes a View once its confirmation was answered: a shared one, or one whose owner follows
   * it, whose deletion removes what nothing brings back (review S2). Answers once the server has.
   */
  const removeConfirmed = (view: ViewRow) => {
    clear();
    return confirmed.remove.mutateAsync({ project_id: projectId, view_id: view.id }).then(() => {
      say(`View ${view.name} deleted`);
      if (shown.current) leave();
    });
  };
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: viewList(projectId).queryKey });
    clear();
  };
  return {
    /** On a phone, which has a select of every View and no tabs. */
    phone,
    saved,
    current,
    unknown,
    /** Whether a link the reader cannot open as a View carries a filter of its own (S6). */
    linkFiltered: unknown && treeOf(search) !== undefined,
    changed: !unknown && !sameList(search, current.search),
    /** Who a Visible to now being sent would leave the View with: true for everyone. */
    sharing: confirmed.share.isPending ? confirmed.share.variables?.input.is_shared : undefined,
    failed:
      writes.create.error ?? writes.update.error ?? writes.remove.error ?? confirmed.share.error,
    shown,
    clear,
    settle,
    update,
    saveAsNew,
    share,
    remove,
    removeConfirmed,
    reload,
  };
}

export type ViewActs = ReturnType<typeof useViewActs>;
