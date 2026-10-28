import type { ViewRow } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, UsersIcon } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { OFFLINE_REASON, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextField } from "@/components/fields";
import { everyoneIn, SaveAsNewView } from "@/components/save-as-new-view";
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
import { useRememberedFilter } from "@/lib/display";
import { useFocusOn } from "@/lib/focus";
import { useViewFollows } from "@/lib/follows";
import { uuidv7 } from "@/lib/ids";
import { useOnline } from "@/lib/online";
import { mayShareViews, type Session, useSession } from "@/lib/session";
import { useShownBuiltInViews } from "@/lib/shown-views";
import { say } from "@/lib/toasts";
import {
  pendingRow,
  useConfirmedViewWrites,
  useViewRows,
  useViewWrites,
  viewList,
} from "@/lib/views";
import { sendWrite } from "@/lib/writes";

/** How many saved Views show as tabs; the rest, and the current one's neighbours, are under More views. */
const SAVED_TABS = 3;
const VIEW_SELECT = "view-select";
const tabId = (viewId: string) => `view-tab-${viewId}`;

type Go = (next: CasesSearch, options?: { replace?: boolean }) => void;

/**
 * The Views of the list: the built-in ones, then those saved in the Project, as tabs on a wide
 * screen (the saved ones past the first few under More views) and a select on a phone. A list
 * changed from its View says so and offers to reset it, save it to the View when the server says
 * the reader may, or save it as a new View, named from its filter and, for whoever may share, for
 * whom in the same form (RL-8). The current saved View's menu sits beside its tab. A link to a View
 * the reader cannot open shows its filters and says so, with no change marked. Saving asks the
 * server to refuse a View that changed since it was read, and a refusal offers to read it again.
 */
export function ViewsBar({
  projectId,
  search,
  go,
  display,
  projectName = "the project",
  draftName = "",
}: {
  projectId: string;
  search: CasesSearch;
  go: Go;
  /** How the list shows now, which a View saved from it keeps as its default. */
  display?: ListDisplay | undefined;
  /** The Project's name, which Visible to names. */
  projectName?: string;
  /** A new View's name, drafted from what the filter adds to the View's. */
  draftName?: string;
}) {
  const session = useSession();
  const online = useOnline();
  const rows = useViewRows(useSuspenseQuery(viewList(projectId)).data.items, projectId);
  const offlineId = useId();
  const [mode, setMode] = useState<"idle" | "naming">("idle");
  const { tabs, tabsClass } = useTabsOverflow();
  const phone = useIsMobile();
  const menuButton = useRef<HTMLButtonElement>(null);
  const bar = useViewActs(projectId, projectName, search, go, display, rows, session, phone);
  const { current, changed, unknown } = bar;
  const builtIn = useShownBuiltInViews(builtInViews, projectId, current.id);
  const views: View[] = [
    ...builtIn,
    ...bar.saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row), row })),
  ];
  const { row } = current;
  const tabbed = builtIn.length + SAVED_TABS;
  const inline = views.filter((v, i) => i < tabbed || v.id === current.id);
  const overflow = views.slice(tabbed).filter((v) => v.id !== current.id);
  const open = (view: View, options?: { replace?: boolean }) => {
    bar.clear();
    go(openView(view.id, view.search), options);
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
            bar.settle(current.id);
            // Linear's undo of a filter change: the list as it was, its changes unsaved.
            say(`Reset view ${current.name}`, {
              undo: () => {
                if (bar.shown.current) go(before, { replace: true });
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
                  bar.update(row, viewOf(search, viewDisplay(current)));
                  bar.settle(row.id);
                },
              },
            ]
          : []),
        {
          id: "save-new",
          label: "Save as new view",
          run: () => {
            bar.clear();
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
  const offline = !online && (changed || row?.may_change);
  const unsent = offline
    ? { disabled: true, focusableWhenDisabled: true, "aria-describedby": offlineId }
    : {};
  const naming = (label?: string) => (
    <SaveAsNewView
      key="save-new"
      open={mode === "naming"}
      onOpenChange={(next) => {
        if (next) bar.clear();
        setMode(next ? "naming" : "idle");
      }}
      onSave={bar.saveAsNew}
      draft={draftName}
      shareTo={mayShareViews(session, projectId) ? projectName : undefined}
      triggerProps={online ? {} : unsent}
      {...(label ? { label } : {})}
    />
  );
  const menu = row && (
    <ViewMenu
      projectId={projectId}
      projectName={projectName}
      view={row}
      bar={bar}
      unsent={unsent}
      trigger={menuButton}
    />
  );

  return (
    <div className="contents md:flex md:flex-col md:border-b md:px-4">
      <div className="contents md:flex md:items-center md:gap-4">
        <nav aria-label="Views" className="flex min-w-0 items-center gap-4 max-md:hidden">
          {/*
           * The tabs scroll sideways inside the room the row leaves them, their end fading, so a
           * changed View's Reset and Save as new view never lie over them (review R3-7). The
           * current saved View's menu sits beside its tab, as Linear's and Attio's view menus do.
           */}
          <div ref={tabs} className={tabsClass}>
            {inline.map((view) => (
              <ViewTab
                key={view.id}
                view={view}
                current={!unknown && view.id === current.id}
                changed={changed}
                onClick={bar.clear}
                menu={!phone && view.id === current.id ? menu : undefined}
              />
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
        {phone && menu}
        {(changed || mode !== "idle" || unknown) && (
          <div className="flex flex-wrap items-center gap-1 max-md:order-last max-md:w-full md:ml-auto md:shrink-0 md:flex-nowrap">
            {/* Said beside the control just used, so a popover open over the bar says its own
                once, not twice (OfflineNote). */}
            {offline && (
              <OfflineNote id={offlineId}>
                You are offline. Saving a view needs a connection.
              </OfflineNote>
            )}
            {unknown && (
              <>
                <p role="status" className="text-sm text-muted-foreground">
                  This view is private or was deleted. Showing its filters.
                </p>
                {naming("Save as my view")}
              </>
            )}
            {actions.map((action) =>
              action.id === "save-new" ? (
                naming()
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
          </div>
        )}
      </div>
      <Failed error={bar.failed} reload={bar.reload} />
    </div>
  );
}

/**
 * What the bar does, and the View it shows: saving, sharing, renaming and deleting, each by its
 * write class. A View private to its owner is soft data, changed at once with Undo; who sees it,
 * a View saved shared and Visible to, waits for the server's answer (FB-2; RL-8).
 */
function useViewActs(
  projectId: string,
  projectName: string,
  search: CasesSearch,
  go: Go,
  display: ListDisplay | undefined,
  rows: ViewRow[],
  session: Session,
  phone: boolean,
) {
  const queryClient = useQueryClient();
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
  const clear = () => {
    for (const write of [writes.create, writes.update, writes.remove, confirmed.share])
      write.reset();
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
    // The View saved from goes back to its own filter, so it is no longer marked changed (RL-8a).
    const opened = () => {
      if (source.remembered !== null) source.remember(null);
      go({ view: id, ...list }, { replace: true });
      settle(id);
    };
    clear();
    if (shared)
      return confirmed.create.mutateAsync({ ...input, is_shared: true }).then(() => {
        say(`Saved view ${name}, shared with ${everyoneIn(projectName).toLowerCase()}`);
        if (shown.current) opened();
      });
    writes.create.mutate(input, { onError: () => go(before, { replace: true }) });
    opened();
    return undefined;
  };
  const share = (view: ViewRow, shared: boolean) => {
    clear();
    const of = { project_id: projectId, view_id: view.id };
    confirmed.share.mutate(
      // Who sees it, not what it holds: no version is asked for, so a View saved a moment ago, or
      // its filter changed elsewhere, is shared all the same and keeps what it holds.
      { ...of, is_shared: shared },
      {
        onSuccess: () =>
          say(
            shared
              ? `Shared ${view.name} with ${everyoneIn(projectName).toLowerCase()}`
              : `Made ${view.name} private`,
            {
              // The opposite write, which waits for the server too.
              undo: () =>
                sendWrite(
                  queryClient,
                  "update-view",
                  { ...of, is_shared: !shared },
                  { invalidates: [viewList(projectId).queryKey] },
                ).then(
                  () => true,
                  (error: unknown) => {
                    say(error instanceof Error ? error.message : "It could not be undone.");
                    return false;
                  },
                ),
            },
          ),
      },
    );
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
  const reload = async () => {
    await queryClient.invalidateQueries({ queryKey: viewList(projectId).queryKey });
    clear();
  };
  return {
    saved,
    current,
    unknown,
    changed: !unknown && !sameList(search, current.search),
    writes,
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
    reload,
  };
}

type Bar = ReturnType<typeof useViewActs>;

/** Whether the bar is still shown, read when a write settles. */
function useShown() {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return shown;
}

/** One View's tab: its name, a shared mark, the current one's changed dot, and its menu beside it. */
function ViewTab({
  view,
  current,
  changed,
  onClick,
  menu,
}: {
  view: View;
  current: boolean;
  changed: boolean;
  onClick: () => void;
  menu: ReactNode;
}) {
  return (
    <>
      <Link
        id={tabId(view.id)}
        to="."
        search={() => openView(view.id, view.search)}
        onClick={onClick}
        // The router would mark All's tab under every View; the tab is the View the list came from.
        activeOptions={{ exact: true }}
        aria-current={current ? "page" : undefined}
        className={`${tabLink} max-w-48 shrink-0`}
      >
        <span className="truncate">{view.name}</span>
        {view.row?.is_shared && <SharedMark />}
        {current && changed && (
          <span
            role="img"
            aria-label="Changed"
            className="size-1.5 shrink-0 rounded-full bg-foreground"
          />
        )}
      </Link>
      {menu}
    </>
  );
}

/** A refused write, said under the bar; a conflict offers to read the View again. */
function Failed({ error, reload }: { error: Error | null; reload: () => Promise<void> }) {
  if (!error) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pb-2 max-md:order-last max-md:w-full">
      {error instanceof ApiError && error.code === "conflict" ? (
        <>
          <p className="text-sm">{error.message}</p>
          <Button variant="outline" size="sm" onClick={() => void reload()} touch>
            Reload view
          </Button>
        </>
      ) : (
        <ErrorMessage error={error} />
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
 * A saved View's menu, beside its tab, as Linear's and Attio's view menus are: to whoever may
 * change it, Rename; to anyone, Copy link; to whoever may share it, Visible to, which waits for
 * the server and says "Saving…" on the choice meanwhile, the menu kept open; then Favorite and
 * Subscribe, as Linear's view menu offers; Delete last, for whoever may change it.
 */
function ViewMenu({
  projectId,
  projectName,
  view,
  bar,
  unsent,
  trigger,
}: {
  projectId: string;
  projectName: string;
  view: ViewRow;
  bar: Bar;
  unsent: object;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const follows = useViewFollows(projectId, view.id);
  const [renaming, setRenaming] = useState(false);
  // Rename opens a form, which keeps focus as the menu closes, as the list menu's As of does.
  const opening = useRef(false);
  const copy = useCopyLink(view);
  const saving = bar.sharing;
  const visibility = (shared: boolean) =>
    `${shared ? everyoneIn(projectName) : "Only me"}${saving === shared ? " · Saving…" : ""}`;
  return (
    <>
      <DropdownMenu
        onOpenChange={(next: boolean) => {
          if (next) opening.current = false;
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              ref={trigger}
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
        <DropdownMenuContent align="start" className="min-w-60" finalFocus={() => !opening.current}>
          {view.may_change && (
            <DropdownMenuItem
              onClick={() => {
                opening.current = true;
                setRenaming(true);
              }}
            >
              Rename…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={copy}>Copy link</DropdownMenuItem>
          {view.may_change && view.may_share && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Visible to</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={view.is_shared ? "project" : "me"}
                  onValueChange={(value: string) => bar.share(view, value === "project")}
                >
                  {[false, true].map((shared) => (
                    <DropdownMenuRadioItem
                      key={String(shared)}
                      value={shared ? "project" : "me"}
                      disabled={saving !== undefined}
                      closeOnClick={false}
                    >
                      {visibility(shared)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
            </>
          )}
          <DropdownMenuSeparator />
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
          {view.may_change && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => bar.remove(view)}>
                Delete view
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <RenameView
        view={view}
        open={renaming}
        onOpenChange={setRenaming}
        anchor={trigger}
        onRename={(name) => bar.update(view, { name })}
      />
    </>
  );
}

/** Copies a saved View's own link, its filter as saved, and says whom it opens for. */
function useCopyLink(view: ViewRow) {
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  return async () => {
    const { href } = router.buildLocation({
      to: pathname,
      search: openView(view.id, searchOf(view)),
    });
    await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
    say(
      view.is_shared
        ? `Copied the link to ${view.name}`
        : `Copied the link to ${view.name}. It is private, so others see only its filters.`,
    );
  };
}

/** Rename, beside the View's menu button: its name, changed at once with Undo (a soft write). */
function RenameView({
  view,
  open,
  onOpenChange,
  anchor,
  onRename,
}: {
  view: ViewRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLButtonElement | null>;
  onRename: (name: string) => void;
}) {
  const id = useId();
  const [name, setName] = useState(view.name);
  const [unnamed, setUnnamed] = useState(false);
  return (
    <AnchoredForm
      open={open}
      onOpenChange={(next) => {
        if (next) setName(view.name);
        setUnnamed(false);
        onOpenChange(next);
      }}
      anchor={anchor}
      title="Rename view"
      act="Rename"
      pending={false}
      form={{
        handleSubmit: () => {
          const named = name.trim();
          if (!named) return setUnnamed(true);
          if (named !== view.name) onRename(named);
          onOpenChange(false);
        },
      }}
    >
      <TextField
        id={id}
        label="Name"
        value={name}
        onChange={(event) => {
          setUnnamed(false);
          setName(event.target.value);
        }}
        problem={unnamed ? "Name the view to save it." : undefined}
      />
    </AnchoredForm>
  );
}

/** The View tabs' row, its end fading while they run past the room it has, measured as it resizes. */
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
  const tabsClass = cn(
    "flex min-w-0 items-center gap-4 no-scrollbar overflow-x-auto",
    tabsOverflow && "mask-r-from-85%",
  );
  return { tabs, tabsClass };
}
