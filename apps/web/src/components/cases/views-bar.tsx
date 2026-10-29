import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, UsersIcon } from "lucide-react";
import {
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { OFFLINE_REASON, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { SaveAsNewView } from "@/components/save-as-new-view";
import { tabLink } from "@/components/tab-link";
import { inGroup, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { builtInViews, openView, searchOf, type View, viewDisplay, viewOf } from "@/lib/case-list";
import { favouriteViews } from "@/lib/follows";
import { useOnline } from "@/lib/online";
import { mayShareViews, useSession } from "@/lib/session";
import { useShownBuiltInViews } from "@/lib/shown-views";
import { say } from "@/lib/toasts";
import { tabId, useViewActs, VIEW_SELECT, type ViewActs, type ViewActsOptions } from "./view-acts";
import { useViewMenu, ViewMenu, type ViewMenuOf } from "./view-menu";

/** How many saved Views show as tabs; the rest, and the current one's neighbours, are under More views. */
const SAVED_TABS = 3;

/**
 * The views bar's acts and its View's menu, which the page draws once: the bar, the list's "…" on
 * a phone (review S9), and the layers the menu opens.
 */
export function useViewsBar(options: ViewActsOptions) {
  const acts = useViewActs(options);
  const menu = useViewMenu(acts, options.projectId, options.projectName);
  return { acts, menu };
}

/**
 * The Views of the list: the built-in ones, then the saved ones that are the reader's tabs, as
 * tabs on a wide screen, and every View in a select on a phone. A saved View is a tab for its
 * owner and for whoever favorites it; a shared View is listed for everyone under More views
 * (owner, 28 October: Linear lists a team's views and tabs only those a person keeps). A list
 * changed from its View says so and offers to reset it, save it to the View when the server says
 * the reader may, or save it as a new View, named from its filter and, for whoever may share, for
 * whom in the same form (RL-8). Every saved tab keeps a place for its menu, which the current one
 * fills, so changing View moves no tab (review B2); on a phone the menu's items are the list's own
 * "…"'s first section (S9). A link to a View the reader cannot open says so, with no change
 * marked. Saving asks the server to refuse a View that changed since it was read, and a refusal
 * offers to read it again.
 */
export function ViewsBar({
  projectId,
  projectName = "the project",
  draftName = "",
  search,
  go,
  acts,
  menu,
}: {
  projectId: string;
  /** The Project's name, which Visible to names. */
  projectName?: string;
  /** A new View's name, drafted from what the filter adds to the View's. */
  draftName?: string;
  search: ViewActsOptions["search"];
  go: ViewActsOptions["go"];
  acts: ViewActs;
  menu: ViewMenuOf;
}) {
  const session = useSession();
  const online = useOnline();
  const offlineId = useId();
  const [mode, setMode] = useState<"idle" | "naming">("idle");
  const { tabs, tabsClass } = useTabsOverflow();
  const phone = useIsMobile();
  const { current, changed, unknown } = acts;
  useCurrentTabInView(tabs, unknown ? undefined : current.id);
  const builtIn = useShownBuiltInViews(builtInViews, projectId, current.id);
  const kept = new Set(useQuery(favouriteViews).data?.items.map((f) => f.view_id) ?? []);
  const { inline, overflow } = tabsOf(builtIn, acts, session.actor.id, kept);
  const views: View[] = [...builtIn, ...acts.saved.map(asView)];
  const { row } = current;
  const open = (view: View, options?: { replace?: boolean }) => {
    acts.clear();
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
            acts.settle(current.id);
            // Linear's undo of a filter change: the list as it was, its changes unsaved.
            say(`Reset view ${current.name}`, {
              undo: () => {
                if (acts.shown.current) go(before, { replace: true });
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
                  acts.update(row, viewOf(search, viewDisplay(current)));
                  acts.settle(row.id);
                },
              },
            ]
          : []),
        {
          id: "save-new",
          label: "Save as new view",
          run: () => {
            acts.clear();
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
        if (next) acts.clear();
        setMode(next ? "naming" : "idle");
      }}
      onSave={acts.saveAsNew}
      draft={draftName}
      shareTo={mayShareViews(session, projectId) ? projectName : undefined}
      triggerProps={online ? {} : unsent}
      {...(label ? { label } : {})}
    />
  );

  return (
    <div className="contents md:flex md:flex-col md:border-b md:px-4">
      <div className="contents md:flex md:items-center md:gap-4">
        <nav aria-label="Views" className="flex min-w-0 items-center gap-4 max-md:hidden">
          {/*
           * The tabs scroll sideways inside the room the row leaves them, their end fading, so a
           * changed View's Reset and Save as new view never lie over them (review R3-7). Each
           * saved tab keeps its menu's place, which only the current one fills (review B2).
           */}
          <div ref={tabs} className={tabsClass}>
            {inline.map((view) => (
              <ViewTab
                key={view.id}
                view={view}
                current={!unknown && view.id === current.id}
                changed={changed}
                onClick={acts.clear}
                onFocus={(event) => {
                  // Reached by the keyboard, a tab is brought into view; a pointer's press never
                  // scrolls the strip under it (B2).
                  if (event.currentTarget.matches(":focus-visible"))
                    reveal(event.currentTarget, tabs.current);
                }}
                menu={
                  view.row &&
                  (!phone && view.id === current.id ? (
                    <ViewMenu menu={menu} unsent={unsent} />
                  ) : (
                    <span aria-hidden className="size-7 shrink-0" />
                  ))
                }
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
                  {acts.linkFiltered
                    ? "This view is private or was deleted. Showing the filters its link carries."
                    : "This view is private or was deleted. Showing all cases."}
                </p>
                {acts.linkFiltered && naming("Save as my view")}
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
      <Failed error={acts.failed} reload={acts.reload} />
    </div>
  );
}

const asView = (row: ViewActs["saved"][number]): View => ({
  id: row.id,
  name: row.name,
  search: searchOf(row),
  row,
});

/**
 * The tabs and the rest: the built-in Views; then every saved View the reader keeps among their
 * favorites, which is their pin and always a tab (owner, 28 October; review R2-S2); then their own
 * saved Views, by name, in the places left of the first few; and the current View wherever it is.
 * Every saved View that is not a kept tab, shared ones included, is listed under More views, the
 * current one too, so opening one from there leaves More views where it was (R2-S3).
 */
function tabsOf(builtIn: View[], acts: ViewActs, reader: string, kept: Set<string>) {
  const favorites = acts.saved.filter((r) => kept.has(r.id));
  const room = Math.max(0, SAVED_TABS - favorites.length);
  const own = acts.saved
    .filter((r) => r.owner_actor_id === reader && !kept.has(r.id))
    .slice(0, room);
  const pinned = acts.saved.filter((r) => favorites.includes(r) || own.includes(r));
  const current = acts.current.row;
  const inline: View[] = [
    ...builtIn,
    ...pinned.map(asView),
    ...(current && !pinned.includes(current) ? [asView(current)] : []),
  ];
  const overflow = acts.saved.filter((r) => !pinned.includes(r)).map(asView);
  return { inline, overflow };
}

/** One View's tab: its name, a shared mark, the current one's changed dot, and its menu beside it. */
function ViewTab({
  view,
  current,
  changed,
  onClick,
  onFocus,
  menu,
}: {
  view: View;
  current: boolean;
  changed: boolean;
  onClick: () => void;
  onFocus: (event: FocusEvent<HTMLAnchorElement>) => void;
  menu: ReactNode;
}) {
  return (
    <>
      <Link
        id={tabId(view.id)}
        to="."
        search={() => openView(view.id, view.search)}
        onClick={onClick}
        onFocus={onFocus}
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

/** Scrolls `tab` into `strip`'s view, nearest edge first, when it is not wholly in view there. */
function reveal(tab: HTMLElement | null, strip: HTMLElement | null) {
  if (!tab || !strip) return;
  const at = tab.getBoundingClientRect();
  const room = strip.getBoundingClientRect();
  if (at.left >= room.left - 0.5 && at.right <= room.right + 0.5) return;
  tab.scrollIntoView({ inline: "nearest", block: "nearest" });
}

/**
 * Brings the current View's tab into the strip's view when the current View changes, as one
 * opened from More views is placed last (review R2-S3); a tab already wholly in view, as one a
 * pointer just pressed, is left where it is, so nothing moves under the pointer (B2).
 */
function useCurrentTabInView(strip: RefObject<HTMLDivElement | null>, viewId: string | undefined) {
  useEffect(() => {
    if (viewId) reveal(document.getElementById(tabId(viewId)), strip.current);
  }, [viewId, strip]);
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
