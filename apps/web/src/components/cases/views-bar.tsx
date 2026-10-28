import type { ViewRow } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, UsersIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { OFFLINE_REASON, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { SaveAsNewView } from "@/components/save-as-new-view";
import { tabLink } from "@/components/tab-link";
import { inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import {
  builtInViews,
  type CasesSearch,
  type ListDisplay,
  openView,
  sameList,
  searchOf,
  type View,
  viewDisplay,
  viewFrom,
  viewOf,
} from "@/lib/case-list";
import { useFocusOn } from "@/lib/focus";
import { useViewFollows } from "@/lib/follows";
import { uuidv7 } from "@/lib/ids";
import { useOnline } from "@/lib/online";
import { useSession } from "@/lib/session";
import { useShownBuiltInViews } from "@/lib/shown-views";
import { say } from "@/lib/toasts";
import { pendingRow, useViewRows, useViewWrites, viewList } from "@/lib/views";

/** How many saved Views show as tabs; the rest, and the current one's neighbours, are under More views. */
const SAVED_TABS = 3;
const VIEW_SELECT = "view-select";
const tabId = (viewId: string) => `view-tab-${viewId}`;

/**
 * The Views of the list: the built-in ones, then those saved in the Project, as tabs on a wide
 * screen (the saved ones past the first few under More views) and a select on a phone. A list
 * changed from its View says so and offers to reset it, save it to the View when the server says
 * the reader may, or save it as a new View. Saving asks the server to refuse a View that changed
 * since it was read, and a refusal offers to read it again.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function ViewsBar({
  projectId,
  search,
  go,
  display,
}: {
  projectId: string;
  search: CasesSearch;
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
  /** How the list shows now, which a View saved from it keeps as its default. */
  display?: ListDisplay | undefined;
}) {
  const session = useSession();
  const online = useOnline();
  const queryClient = useQueryClient();
  const rows = useViewRows(useSuspenseQuery(viewList(projectId)).data.items, projectId);
  const offlineId = useId();
  // A delete's Undo, pressed while the list is still shown, opens the View made again.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const writes = useViewWrites(projectId, session, (restored) => {
    if (!shown.current) return;
    go(openView(restored.id, searchOf(restored)), { replace: true });
    settle(restored.id);
  });
  const [mode, setMode] = useState<"idle" | "naming">("idle");
  const { tabs, tabsOverflow } = useTabsOverflow();
  const focusOn = useFocusOn();
  const phone = useIsMobile();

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
  const builtIn = useShownBuiltInViews(builtInViews, projectId, current.id);
  const views: View[] = [
    ...builtIn,
    ...saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row), row })),
  ];
  const { row } = current;
  const changed = !sameList(search, current.search);
  const failed = writes.create.error ?? writes.update.error ?? writes.remove.error;
  const tabbed = builtIn.length + SAVED_TABS;
  const inline = views.filter((v, i) => i < tabbed || v.id === current.id);
  const overflow = views.slice(tabbed).filter((v) => v.id !== current.id);
  const clear = () => {
    writes.create.reset();
    writes.update.reset();
    writes.remove.reset();
  };
  const open = (view: View, options?: { replace?: boolean }) => {
    clear();
    go(openView(view.id, view.search), options);
  };
  /** Puts focus on the View's tab, or on a phone the select, once the bar shows it. */
  const settle = (id: string) => {
    focusOn(phone ? VIEW_SELECT : tabId(id));
    setMode("idle");
  };

  const saveAsNew = (name: string) => {
    const id = uuidv7();
    const before = search;
    const { process_id, definition } = viewOf(search, display);
    clear();
    writes.create.mutate(
      { project_id: projectId, id, name, definition, ...(process_id ? { process_id } : {}) },
      { onError: () => go(before, { replace: true }) },
    );
    const { view: _view, ...list } = search;
    go({ view: id, ...list }, { replace: true });
    settle(id);
  };
  const update = (
    view: ViewRow,
    change: { definition?: ViewRow["definition"]; process_id?: string | null; is_shared?: boolean },
  ) => {
    clear();
    writes.update.mutate({
      project_id: projectId,
      view_id: view.id,
      expected_updated_at: view.updated_at,
      ...change,
    });
  };
  const remove = (view: ViewRow) => {
    const before = search;
    const first = builtInViews[0] as View;
    clear();
    writes.remove.mutate(
      { project_id: projectId, view_id: view.id },
      { onError: () => go(before, { replace: true }) },
    );
    go(openView(first.id, first.search), { replace: true });
    settle(first.id);
  };
  const actions = changed
    ? [
        {
          id: "reset",
          label: "Reset",
          keywords: ["view", "filter"],
          run: () => {
            const before = search;
            open(current, { replace: true });
            settle(current.id);
            // Linear's undo of a filter change: the list as it was, its changes unsaved.
            say(`Reset view ${current.name}`, {
              undo: () => {
                if (shown.current) go(before, { replace: true });
              },
            });
          },
        },
        ...(row?.may_change
          ? [
              {
                id: "save",
                label: "Save changes",
                keywords: ["view"],
                run: () => {
                  // The filter is saved; the View's display for everyone stays as it was.
                  update(row, viewOf(search, viewDisplay(current)));
                  settle(row.id);
                },
              },
            ]
          : []),
        {
          id: "save-new",
          label: "Save as new view",
          run: () => {
            clear();
            setMode("naming");
          },
        },
      ]
    : [];
  const sendable = (action: { id: string }) => online || action.id === "reset";
  // Saving needs a connection; offline the palette says so. Registered again on each render, since
  // what it runs changes with it.
  useActions(
    inGroup(
      "This view",
      actions.map((action) =>
        sendable(action) ? action : { ...action, enabled: false, disabledReason: OFFLINE_REASON },
      ),
    ),
  );
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: viewList(projectId).queryKey });
    clear();
  };
  const offline = !online && (changed || row?.may_change);
  const unsent = offline
    ? { disabled: true, focusableWhenDisabled: true, "aria-describedby": offlineId }
    : {};

  return (
    <div className="contents md:flex md:flex-col md:border-b md:px-4">
      <div className="contents md:flex md:items-center md:gap-4">
        <nav aria-label="Views" className="flex min-w-0 items-center gap-4 max-md:hidden">
          {/*
           * The tabs scroll sideways inside the room the row leaves them, their end fading, so a
           * changed View's Reset and Save as new view never lie over them (review R3-7).
           */}
          <div
            ref={tabs}
            className={cn(
              "flex min-w-0 items-center gap-4 overflow-x-auto [scrollbar-width:none]",
              tabsOverflow && "mask-r-from-85%",
            )}
          >
            {inline.map((view) => (
              <Link
                key={view.id}
                id={tabId(view.id)}
                to="."
                search={() => openView(view.id, view.search)}
                onClick={clear}
                // The router would mark All's tab under every View; the tab is the View the list came from.
                activeOptions={{ exact: true }}
                aria-current={view.id === current.id ? "page" : undefined}
                className={`${tabLink} max-w-48 shrink-0`}
              >
                <span className="truncate">{view.name}</span>
                {view.row?.is_shared && <SharedMark />}
                {view.id === current.id && changed && (
                  <span
                    role="img"
                    aria-label="Changed"
                    className="size-1.5 shrink-0 rounded-full bg-foreground"
                  />
                )}
              </Link>
            ))}
          </div>
          {overflow.length > 0 && (
            <MoreViews views={overflow} reader={session.actor.id} open={open} />
          )}
        </nav>
        <NativeSelect
          id={VIEW_SELECT}
          aria-label="View"
          size="touch"
          value={current.id}
          onChange={(event) => {
            const view = views.find((v) => v.id === event.target.value);
            if (view) open(view);
          }}
          className="flex-1 md:hidden"
        >
          {views.map((view) => (
            <NativeSelectOption key={view.id} value={view.id}>
              {view.name}
              {changed && view.id === current.id ? " (changed)" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {(changed || mode !== "idle" || row) && (
          <div className="flex flex-wrap items-center gap-1 max-md:order-last max-md:w-full md:ml-auto md:shrink-0 md:flex-nowrap">
            {/* Said beside the control just used, so a popover open over the bar says its own
                once, not twice (OfflineNote). */}
            {offline && (
              <OfflineNote id={offlineId}>
                You are offline. Saving a view needs a connection.
              </OfflineNote>
            )}
            {actions.map((action) =>
              action.id === "save-new" ? (
                <SaveAsNewView
                  key={action.id}
                  open={mode === "naming"}
                  onOpenChange={(next) => {
                    if (next) clear();
                    setMode(next ? "naming" : "idle");
                  }}
                  onSave={saveAsNew}
                  triggerProps={sendable(action) ? {} : unsent}
                />
              ) : (
                <Button
                  key={action.id}
                  variant="ghost"
                  size="sm"
                  onClick={action.run}
                  touch
                  className={action.id === "reset" ? "text-muted-foreground" : undefined}
                  {...(sendable(action) ? {} : unsent)}
                >
                  {action.label}
                </Button>
              ),
            )}
            {row && (
              <ViewMenu
                projectId={projectId}
                view={row}
                onShare={(is_shared) => update(row, { is_shared })}
                onDelete={() => remove(row)}
                unsent={unsent}
              />
            )}
          </div>
        )}
      </div>
      {failed && (
        <div className="flex flex-wrap items-center gap-2 pb-2 max-md:order-last max-md:w-full">
          {failed instanceof ApiError && failed.code === "conflict" ? (
            <>
              <p className="text-sm">{failed.message}</p>
              <Button variant="outline" size="sm" onClick={() => void reload()} touch>
                Reload view
              </Button>
            </>
          ) : (
            <ErrorMessage error={failed} />
          )}
        </div>
      )}
    </div>
  );
}

/** The mark a shared View carries in its tab. */
function SharedMark() {
  return <UsersIcon role="img" aria-label="Shared" className="size-3.5 shrink-0" />;
}

/** The saved Views that are not tabs: the reader's own, then those shared with the Project. */
function MoreViews({
  views,
  reader,
  open,
}: {
  views: View[];
  reader: string;
  open: (view: View) => void;
}) {
  const groups = [
    { label: "Your views", views: views.filter((v) => v.row?.owner_actor_id === reader) },
    { label: "Shared", views: views.filter((v) => v.row?.owner_actor_id !== reader) },
  ].filter((group) => group.views.length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" />}
      >
        More views
        <ChevronDownIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-72 min-w-56">
        {groups.map((group) => (
          <DropdownMenuGroup key={group.label}>
            <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
            {group.views.map((view) => (
              <DropdownMenuItem key={view.id} onClick={() => open(view)}>
                <span className="truncate">{view.name}</span>
                {view.row?.is_shared && <SharedMark />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A saved View's menu: to anyone who reads it, Favorite, which lists it in the sidebar, and Subscribe,
 * which tells their Inbox of each case that newly matches, as Linear's view menu offers; to whoever
 * may change it, sharing and deleting.
 */
function ViewMenu({
  projectId,
  view,
  onShare,
  onDelete,
  unsent,
}: {
  projectId: string;
  view: ViewRow;
  onShare: (shared: boolean) => void;
  onDelete: () => void;
  unsent: object;
}) {
  const follows = useViewFollows(projectId, view.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${view.name}`}
            touch
            {...unsent}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuCheckboxItem
          checked={follows.favourite}
          onCheckedChange={follows.toggleFavourite}
        >
          Favorite
        </DropdownMenuCheckboxItem>
        {view.target === "cases" && (
          <DropdownMenuCheckboxItem
            checked={follows.subscribed}
            onCheckedChange={follows.toggleSubscription}
          >
            Subscribe to new matches
          </DropdownMenuCheckboxItem>
        )}
        {view.target === "cases" && (
          <DropdownMenuCheckboxItem
            checked={follows.statusChanges}
            onCheckedChange={follows.toggleStatusChanges}
          >
            Subscribe to state changes
          </DropdownMenuCheckboxItem>
        )}
        {view.may_change && view.may_share && (
          <DropdownMenuCheckboxItem
            checked={view.is_shared}
            onCheckedChange={(shared: boolean) => onShare(shared)}
          >
            Shared with the project
          </DropdownMenuCheckboxItem>
        )}
        {view.may_change && (
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            Delete view
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether the View tabs run past the room the row leaves them, measured as it resizes. */
function useTabsOverflow() {
  const tabs = useRef<HTMLDivElement>(null);
  const [tabsOverflow, setOverflow] = useState(false);
  useEffect(() => {
    const row = tabs.current;
    if (!row) return;
    const measure = () => setOverflow(row.scrollWidth > row.clientWidth + 1);
    const watch = new ResizeObserver(measure);
    watch.observe(row);
    const changes = new MutationObserver(measure);
    changes.observe(row, { childList: true, subtree: true, characterData: true });
    measure();
    return () => {
      watch.disconnect();
      changes.disconnect();
    };
  }, []);
  return { tabs, tabsOverflow };
}
