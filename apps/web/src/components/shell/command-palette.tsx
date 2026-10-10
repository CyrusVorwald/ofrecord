import type { CaseListItem, ViewRow } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ofrecord/ui/components/command";
import { DialogClose } from "@ofrecord/ui/components/dialog";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type NavigateOptions, useMatch, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { CheckIcon, CompassIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { caseMarks } from "@/components/cases/case-row";
import { ErrorMessage } from "@/components/error-message";
import {
  builtInViews,
  firstView,
  listInput,
  openView,
  SEARCH_MS,
  searchOf,
  viewFrom,
} from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { useStoredRows } from "@/lib/replica";
import { apple } from "@/lib/send-keys";
import { administers, mayDelegate, mayStartCase, useSession } from "@/lib/session";
import { cases, type Project } from "@/lib/tables";
import { useViewRows, viewList } from "@/lib/views";

/**
 * One place the palette goes or one thing it does, found by its label and keywords, with a quieter
 * detail and any marks beside it, and the key that does it on the page, `shortcut`; `current` marks
 * the choice in force. `run` puts focus where the reader lands; the palette never sends a command.
 */
export interface PaletteItem {
  value: string;
  label: string;
  detail?: string | undefined;
  marks?: ReactNode;
  shortcut?: string | undefined;
  current?: boolean;
  keywords?: string[];
  run: () => unknown;
}

/**
 * Items under a heading, which also names the group. `unfiltered` items were found elsewhere, and
 * `status` says, beside the heading, that more are on their way.
 */
export interface PaletteGroup {
  value: string;
  items: PaletteItem[];
  unfiltered?: boolean;
  status?: string | undefined;
}

interface Registry {
  register: (rank: number, groups: readonly PaletteGroup[]) => () => void;
}
const RegistryContext = createContext<Registry | null>(null);

// Whether the palette is open, kept outside React so Ctrl or Cmd with K is heard from the moment
// the shell's code loads, before its data has and the palette has mounted.
let open = false;
const listeners = new Set<() => void>();
function setOpen(next: boolean) {
  open = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const shortcut = apple ? "⌘K" : "Ctrl K";

if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    const mod = apple ? event.metaKey : event.ctrlKey;
    // By the key's place, so a layout without a Latin K has one; a key held down acts once.
    if (!mod || event.altKey || event.shiftKey || event.code !== "KeyK") return;
    event.preventDefault();
    if (!event.repeat) setOpen(!open);
  });
}

let ranks = 0;

/**
 * Offers `groups` in the palette while the screen that calls this is shown; each new array is
 * registered again.
 */
export function usePaletteGroups(groups: readonly PaletteGroup[]) {
  const registry = useContext(RegistryContext);
  // Rendering runs from the outside in, so an inner component takes a later rank.
  const [rank] = useState(() => ++ranks);
  useEffect(() => registry?.register(rank, groups), [registry, rank, groups]);
}

/** Opens the palette: in the page header, so a phone reaches it without a keyboard. */
export function PaletteButton({ className }: { className?: string }) {
  if (!useContext(RegistryContext)) return null;
  return (
    <Tip label="Go to" shortcut={shortcut}>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Go to"
        aria-keyshortcuts={apple ? "Meta+K" : "Control+K"}
        onClick={() => setOpen(true)}
        className={cn("max-md:size-11", className)}
      >
        <CompassIcon aria-hidden />
      </Button>
    </Tip>
  );
}

/**
 * The command palette (product principle 6), opened by Ctrl or Cmd with K anywhere in the
 * signed-in app, or by the page header's control. It goes to My work, each Project's cases, the
 * Views of the Project shown, and a case by its number or title through the case list's own
 * search; it signs out; and it offers what the screen shown registers with `usePaletteGroups`.
 * What it lists is fixed as it opens, but for the cases found. Escape closes it and returns
 * focus to where it was; a chosen item runs once it has closed, and focus it leaves on the page's
 * body goes to the page's content.
 */
export function CommandPalette({
  projects,
  project,
  children,
}: {
  projects: Project[];
  project: Project | undefined;
  children: ReactNode;
}) {
  const isOpen = useSyncExternalStore(
    subscribe,
    () => open,
    () => false,
  );
  const [registered, setRegistered] = useState(new Map<number, readonly PaletteGroup[]>());
  const [registry] = useState<Registry>(() => ({
    register: (rank, groups) => {
      setRegistered((before) => new Map(before).set(rank, groups));
      return () =>
        setRegistered((before) => {
          const after = new Map(before);
          after.delete(rank);
          return after;
        });
    },
  }));
  // Read with the shell, so the Views are there when the palette opens.
  const saved = useViewRows(
    useQuery({ ...viewList(project?.id ?? ""), enabled: !!project }).data?.items ?? noViews,
    project?.id ?? "",
  );
  // Each opening starts the list afresh, even one during the close's animation.
  const [opening, setOpening] = useState({ open: isOpen, count: 0 });
  if (opening.open !== isOpen)
    setOpening({ open: isOpen, count: opening.count + (isOpen ? 1 : 0) });
  const chosen = useRef<PaletteItem | null>(null);
  useEffect(() => () => setOpen(false), []);

  return (
    <RegistryContext.Provider value={registry}>
      {children}
      <CommandDialog
        title="Go to"
        open={isOpen}
        onOpenChange={setOpen}
        onOpenChangeComplete={async () => {
          const item = chosen.current;
          chosen.current = null;
          await item?.run();
          if (item && document.activeElement === document.body) focusShown(null);
        }}
      >
        <PaletteList
          key={opening.count}
          registered={[...registered].sort(([a], [b]) => b - a).flatMap(([, groups]) => groups)}
          saved={saved ?? []}
          projects={projects}
          project={project}
          onChoose={(item) => {
            chosen.current = item;
            setOpen(false);
          }}
        />
      </CommandDialog>
    </RegistryContext.Provider>
  );
}

const none: CaseListItem[] = [];
const noViews: ViewRow[] = [];

/** The field and what it finds, from a fresh start each time the palette opens. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function PaletteList({
  registered,
  saved,
  projects,
  project,
  onChoose,
}: {
  registered: PaletteGroup[];
  saved: ViewRow[];
  projects: Project[];
  project: Project | undefined;
  onChoose: (item: PaletteItem) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const search = listInput(project?.id ?? "", { q, limit: 10 });
  const found = useInfiniteQuery({
    ...cases.infiniteListOptions(search),
    enabled: !!project && q !== "",
  });
  const onWork = useMatch({ from: "/_app/work", shouldThrow: false }) !== undefined;
  const list = useMatch({ from: "/_app/projects/$projectSlug/cases/", shouldThrow: false });
  const matchRoute = useMatchRoute();
  const onNew = !!matchRoute({ to: "/projects/$projectSlug/cases/new" });
  const onSettings = !!matchRoute({ to: "/settings", fuzzy: true });
  const onProjects = !!matchRoute({ to: "/settings/projects" });
  const onDelegations = !!matchRoute({ to: "/settings/delegations" });
  const session = useSession();
  const online = useOnline();
  // What the palette lists is fixed as it opens, so nothing moves under a reader about to press Enter.
  const [fixed] = useState(() => ({
    registered,
    saved,
    onWork,
    list,
    onNew,
    onSettings,
    onProjects,
    onDelegations,
  }));

  const go = (to: NavigateOptions) => () => navigate(to);
  const listShown = (p: Project) => fixed.list?.params.projectSlug === p.slug;
  const current =
    project && listShown(project) && fixed.list && viewFrom(fixed.list.search, fixed.saved);
  const views = [
    ...builtInViews,
    ...fixed.saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row) })),
  ];
  // Pending covers a search waiting for a connection as well as one on its way.
  const searching = typed !== "" && (typed !== q || found.isPending);
  // Nothing found for an earlier search can be chosen for this one.
  const rows = useStoredRows("case", (!searching && found.data?.pages[0]?.items) || none, {
    params: search,
  }).rows;
  const failed = typed !== "" && !searching && found.error;
  const total = found.data?.pages[0]?.total ?? 0;

  const groups: PaletteGroup[] = [
    ...fixed.registered,
    ...(project && !fixed.onNew && mayStartCase(session, project)
      ? [
          {
            value: "Create",
            items: [
              {
                value: "new-case",
                label: "New case",
                detail: project.name,
                keywords: ["new", "start", "create"],
                // The form, where the case is started; the palette sends no command.
                run: go({
                  to: "/projects/$projectSlug/cases/new",
                  params: { projectSlug: project.slug },
                }),
              },
            ],
          },
        ]
      : []),
    {
      value: "Go to",
      items: [
        ...(fixed.onWork ? [] : [{ value: "work", label: "My work", run: go({ to: "/work" }) }]),
        ...projects
          .filter((p) => !listShown(p))
          .map((p) => ({
            value: `project:${p.id}`,
            label: `Cases in ${p.name}`,
            run: go({
              to: "/projects/$projectSlug/cases",
              params: { projectSlug: p.slug },
              search: firstView,
            }),
          })),
        ...(administers(session) && !fixed.onSettings
          ? [
              {
                value: "settings",
                label: "Settings",
                keywords: ["members", "invite", "roles"],
                run: go({ to: "/settings/members" }),
              },
            ]
          : []),
        ...(mayDelegate(session) && !fixed.onDelegations
          ? [
              {
                value: "settings-delegations",
                label: "Delegations",
                keywords: ["settings", "delegate", "away", "leave", "on behalf"],
                run: go({ to: "/settings/delegations" }),
              },
            ]
          : []),
        ...(administers(session) && !fixed.onProjects
          ? [
              {
                value: "settings-projects",
                label: "Projects",
                keywords: ["settings", "new project", "create", "templates", "archive"],
                run: go({ to: "/settings/projects" }),
              },
            ]
          : []),
      ],
    },
    ...(project
      ? [
          {
            value: `Views in ${project.name}`,
            items: views.map((view) => ({
              value: `view:${view.id}`,
              label: view.name,
              current: current ? current.id === view.id : false,
              keywords: ["view"],
              run: go({
                to: "/projects/$projectSlug/cases",
                params: { projectSlug: project.slug },
                search: openView(view.id, view.search),
              }),
            })),
          },
        ]
      : []),
    // Signing out needs a connection (UserMenu).
    ...(online
      ? [
          {
            value: "Account",
            items: [
              {
                value: "sign-out",
                label: "Sign out",
                run: () =>
                  document.querySelector<HTMLFormElement>("form#sign-out")?.requestSubmit(),
              },
            ],
          },
        ]
      : []),
    ...(project && typed !== "" && (rows.length > 0 || searching)
      ? [
          {
            value: "Matching cases",
            unfiltered: true,
            status: searching
              ? found.isPaused
                ? "Waiting for a connection"
                : "Searching"
              : undefined,
            items: rows.map((row) => ({
              value: `case:${row.id}`,
              label: `Case ${row.number}`,
              detail: row.title,
              marks: caseMarks(row, false),
              run: go({
                to: "/projects/$projectSlug/cases/$caseId",
                params: { projectSlug: project.slug, caseId: row.id },
              }),
            })),
          },
        ]
      : []),
  ];

  return (
    <Command items={groups} value={query} onValueChange={setQuery}>
      <CommandInput aria-label="Go to" placeholder="Search or go to">
        <DialogClose render={<Button variant="ghost" size="touch" className="-mr-3 md:hidden" />}>
          Cancel
        </DialogClose>
      </CommandInput>
      <CommandList>
        {(group: PaletteGroup, index: number) => (
          <CommandGroup
            // By place: a heading may repeat, as a document's group is named after the document.
            key={index}
            items={group.items}
            heading={group.value}
            status={group.status}
          >
            <CommandCollection>
              {(item: PaletteItem) => (
                <CommandItem
                  key={item.value}
                  value={item}
                  aria-current={item.current || undefined}
                  onClick={() => onChoose(item)}
                  className="max-md:min-h-11"
                >
                  <span className="shrink-0">{item.label}</span>
                  {item.detail && (
                    <span className="min-w-0 truncate text-muted-foreground">{item.detail}</span>
                  )}
                  {item.marks && (
                    <span className="flex shrink-0 items-baseline gap-1 text-xs text-muted-foreground">
                      {item.marks}
                    </span>
                  )}
                  {item.shortcut && (
                    <Kbd aria-hidden className="ml-auto max-md:hidden">
                      {item.shortcut}
                    </Kbd>
                  )}
                  {item.current && <CheckIcon aria-hidden className="ml-auto" />}
                </CommandItem>
              )}
            </CommandCollection>
          </CommandGroup>
        )}
      </CommandList>
      <CommandEmpty>{searching || failed ? "" : "Nothing matches."}</CommandEmpty>
      {failed && (
        <div className="border-t p-3">
          <ErrorMessage error={failed} />
        </div>
      )}
      <p role="status" className="sr-only">
        {typed !== "" && !searching && found.data
          ? `${total} ${total === 1 ? "case matches" : "cases match"}`
          : ""}
      </p>
    </Command>
  );
}
