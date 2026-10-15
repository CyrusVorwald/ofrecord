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
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { type NavigateOptions, useMatch, useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  CompassIcon,
  FileTextIcon,
  ListIcon,
  type LucideIcon,
  PlusIcon,
  SparklesIcon,
  UserIcon,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { caseMarks } from "@/components/cases/case-row";
import { OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { KeyHint } from "@/components/key-hint";
import {
  type DraftSummary,
  draftLabel,
  draftLink,
  openDrafts,
  subjectWords,
} from "@/lib/act-drafts";
import { type Action, bind, GO_KEYS, nearestFirst, ofCurrentRow, registered } from "@/lib/actions";
import {
  builtInViews,
  firstView,
  listInput,
  openView,
  SEARCH_MS,
  searchOf,
  viewFrom,
} from "@/lib/case-list";
import { useShownBuiltInViews } from "@/lib/delivery-failing";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { openState } from "@/lib/open-state";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { useStoredRows } from "@/lib/replica";
import { apple } from "@/lib/send-keys";
import {
  administers,
  isMember,
  mayDelegate,
  mayStartCase,
  type Session,
  useSession,
} from "@/lib/session";
import { cases, type Project } from "@/lib/tables";
import { useViewRows, viewList } from "@/lib/views";

/** An action as the palette lists it, `value` its key within its group. */
type PaletteItem = Action & { value: string };

/**
 * Items under a heading, which also names the group, with the heading's icon when it has one.
 * `unfiltered` items were found elsewhere, and `status` says, beside the heading, that more are
 * on their way.
 */
interface PaletteGroup {
  value: string;
  items: PaletteItem[];
  icon?: LucideIcon | undefined;
  unfiltered?: boolean;
  status?: string | undefined;
}

const item = (action: Action): PaletteItem => ({ ...action, value: action.id });

/**
 * The grouped actions each registration offers, its groups in their order, the innermost first;
 * of a row's, the current row's alone. The rows selected lead, then the current row, then the
 * requirement open, then the page's (`nearestFirst`).
 */
const registeredGroups = (): PaletteGroup[] =>
  nearestFirst(
    registered().flatMap((actions) => {
      const groups = new Map<string, PaletteItem[]>();
      for (const action of actions) {
        if (!action.group || !ofCurrentRow(action)) continue;
        groups.set(action.group, [...(groups.get(action.group) ?? []), item(action)]);
      }
      return [...groups].map(([value, items]) => ({ value, items }));
    }),
  );

// What the reader chose last, for the life of the tab: nothing is persisted (DECISIONS.md, offline
// reads). A case found by a search keeps its own item; any other is offered again only while the
// page offers it.
const RECENTS = 5;
type Recent = { group: string; item: PaletteItem; found: boolean };
let recents: Recent[] = [];
const recentKey = (group: string, value: string) => `${group}\u0000${value}`;

function remember(group: string, chosen: PaletteItem, found: boolean) {
  const key = recentKey(group, chosen.value);
  recents = [
    { group, item: chosen, found },
    ...recents.filter((r) => recentKey(r.group, r.item.value) !== key),
  ].slice(0, RECENTS);
}

/** Forgets what was chosen, as a new tab would. */
export const forgetRecents = () => {
  recents = [];
};

/** The recent choices still offered, each as offered now, under Recent; and the keys they take. */
function recentGroup(offered: PaletteGroup[]): { group?: PaletteGroup; taken: Set<string> } {
  const taken = new Set<string>();
  const items = recents.flatMap((recent) => {
    const key = recentKey(recent.group, recent.item.value);
    const now = offered
      .find((g) => g.value === recent.group)
      ?.items.find((i) => i.value === recent.item.value);
    const shown = now ?? (recent.found ? recent.item : undefined);
    if (!shown || shown.enabled === false) return [];
    taken.add(key);
    return [{ ...shown, value: `recent:${key}` }];
  });
  return items.length ? { group: { value: "Recent", icon: ClockIcon, items }, taken } : { taken };
}

/** Whether the palette is shown, for its button, which a page outside it leaves out. */
const PaletteContext = createContext(false);

const palette = openState();
const setOpen = palette.setOpen;

/** Ctrl or Cmd with K, heard by the palette's own listener; shown in the shortcut help. */
export const PALETTE_KEY = bind("k", {
  local: true,
  display: apple ? "⌘K" : "Ctrl K",
  aria: apple ? "Meta+K" : "Control+K",
});

if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    const mod = apple ? event.metaKey : event.ctrlKey;
    // By the key's place, so a layout without a Latin K has one; a key held down acts once.
    if (!mod || event.altKey || event.shiftKey || event.code !== "KeyK") return;
    event.preventDefault();
    if (!event.repeat) setOpen(!palette.isOpen());
  });
}

/** Opens the palette: in the page header, so a phone reaches it without a keyboard. */
export function PaletteButton({ className }: { className?: string | undefined }) {
  if (!useContext(PaletteContext)) return null;
  return (
    <Tip label="Go to" shortcut={PALETTE_KEY.display}>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Go to"
        aria-keyshortcuts={PALETTE_KEY.aria}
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
 * search; it signs out; and it offers what the screen shown registers with `useActions`.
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
  const isOpen = palette.useOpen();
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
    <PaletteContext.Provider value={true}>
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
          saved={saved ?? []}
          projects={projects}
          project={project}
          onChoose={(group, choice, found) => {
            remember(group, choice, found);
            chosen.current = choice;
            setOpen(false);
          }}
        />
      </CommandDialog>
    </PaletteContext.Provider>
  );
}

/** Where the palette opened, which it leaves out of what it offers. */
function usePlace() {
  const matchRoute = useMatchRoute();
  return {
    onWork: useMatch({ from: "/_app/work", shouldThrow: false }) !== undefined,
    onInbox: useMatch({ from: "/_app/inbox", shouldThrow: false }) !== undefined,
    list: useMatch({ from: "/_app/projects/$projectSlug/cases/", shouldThrow: false }),
    onNew: !!matchRoute({ to: "/projects/$projectSlug/cases/new" }),
    onSettings: !!matchRoute({ to: "/settings", fuzzy: true }),
    onProjects: !!matchRoute({ to: "/settings/projects" }),
    onDelegations: !!matchRoute({ to: "/settings/delegations" }),
    onNotifications: !!matchRoute({ to: "/settings/notifications" }),
  };
}
type Place = ReturnType<typeof usePlace>;

/** A palette item that goes somewhere, anywhere in the app. */
const goes = (id: string, label: string, run: () => unknown, more: Partial<Action> = {}) =>
  item({ id, label, scope: "global", kind: "navigate", run, ...more });

/** The settings pages the reader may go to, but the one shown. */
function settingsItems(session: Session, place: Place, go: (to: NavigateOptions) => () => unknown) {
  const pages = [
    {
      id: "settings",
      label: "Settings",
      keywords: ["members", "invite", "roles"],
      to: "/settings/members",
      offered: administers(session) && !place.onSettings,
    },
    {
      id: "settings-notifications",
      label: "Notifications",
      keywords: ["settings", "email", "daily summary", "mentions", "time zone"],
      to: "/settings/notifications",
      offered: isMember(session) && !place.onNotifications,
    },
    {
      id: "settings-delegations",
      label: "Delegations",
      keywords: ["settings", "delegate", "away", "leave", "on behalf"],
      to: "/settings/delegations",
      offered: mayDelegate(session) && !place.onDelegations,
    },
    {
      id: "settings-projects",
      label: "Projects",
      keywords: ["settings", "new project", "create", "templates", "archive"],
      to: "/settings/projects",
      offered: administers(session) && !place.onProjects,
    },
  ] as const;
  return pages
    .filter((page) => page.offered)
    .map((page) =>
      goes(page.id, page.label, go({ to: page.to }), { keywords: [...page.keywords] }),
    );
}

/**
 * What the palette offers anywhere: New case, My work, each Project's cases, the settings, the
 * Views of the Project shown, the current one marked, and Sign out, disabled offline with why.
 */
function builtInGroups({
  project,
  projects,
  saved,
  builtIn,
  place,
  session,
  online,
  go,
}: {
  project: Project | undefined;
  projects: Project[];
  saved: ViewRow[];
  /** The built-in Views the Project's list shows now. */
  builtIn: typeof builtInViews;
  place: Place;
  session: Session;
  online: boolean;
  go: (to: NavigateOptions) => () => unknown;
}): PaletteGroup[] {
  const listShown = (p: Project) => place.list?.params.projectSlug === p.slug;
  const current = project && listShown(project) && place.list && viewFrom(place.list.search, saved);
  const views = [
    ...builtIn,
    ...saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row) })),
  ];
  const create =
    project && !place.onNew && mayStartCase(session, project)
      ? [
          goes(
            "new-case",
            "New case",
            // The form, where the case is started; the palette sends no command.
            go({ to: "/projects/$projectSlug/cases/new", params: { projectSlug: project.slug } }),
            { detail: project.name, keywords: ["new", "start", "create"] },
          ),
        ]
      : [];
  return [
    ...(create.length ? [{ value: "Create", icon: PlusIcon, items: create }] : []),
    {
      value: "Go to",
      icon: ArrowRightIcon,
      items: [
        ...(place.onInbox
          ? []
          : [goes("inbox", "Inbox", go({ to: "/inbox" }), { hint: GO_KEYS.inbox })]),
        ...(place.onWork
          ? []
          : [goes("work", "My work", go({ to: "/work" }), { hint: GO_KEYS.work })]),
        ...projects
          .filter((p) => !listShown(p))
          .map((p) =>
            goes(
              `project:${p.id}`,
              `Cases in ${p.name}`,
              go({
                to: "/projects/$projectSlug/cases",
                params: { projectSlug: p.slug },
                search: firstView,
              }),
              p.id === project?.id ? { hint: GO_KEYS.cases } : {},
            ),
          ),
        ...settingsItems(session, place, go),
      ],
    },
    ...(project
      ? [
          {
            value: `Views in ${project.name}`,
            icon: ListIcon,
            items: views.map((view) =>
              goes(
                `view:${view.id}`,
                view.name,
                go({
                  to: "/projects/$projectSlug/cases",
                  params: { projectSlug: project.slug },
                  search: openView(view.id, view.search),
                }),
                { current: current ? current.id === view.id : false, keywords: ["view"] },
              ),
            ),
          },
        ]
      : []),
    {
      value: "Account",
      icon: UserIcon,
      items: [
        // Signing out needs a connection (UserMenu).
        item({
          id: "sign-out",
          label: "Sign out",
          scope: "global",
          kind: "soft",
          enabled: online,
          disabledReason: online ? undefined : OFFLINE_REASON,
          run: () => document.querySelector<HTMLFormElement>("form#sign-out")?.requestSubmit(),
        }),
      ],
    },
  ];
}

const noDrafts: DraftSummary[] = [];

/**
 * Needs attention, first, above the current row's own actions and everything else, as Claude lists a
 * pending approval at the top of its palette: each of the reader's open Drafts, by what sending it
 * does, with what it acts on and who drafted it in words; a decision opens in its case's own panel.
 */
function attentionGroup(
  drafts: DraftSummary[],
  keyed: ReadonlyMap<string, ProjectKey>,
  go: (to: NavigateOptions) => () => unknown,
): PaletteGroup[] {
  if (drafts.length === 0) return [];
  const detail = (d: DraftSummary) => {
    const on = subjectWords(d.subject, d.project_id ? keyed.get(d.project_id) : undefined);
    return on ? `${on} · ${draftLabel(d)}` : draftLabel(d);
  };
  return [
    {
      value: "Needs attention",
      icon: SparklesIcon,
      items: drafts.map((d) =>
        goes(`draft:${d.id}`, d.confirmation, go(draftLink(d) as NavigateOptions), {
          detail: detail(d),
          keywords: ["draft", "send", "review"],
        }),
      ),
    },
  ];
}

/** The field and what it finds, from a fresh start each time the palette opens. */
function PaletteList({
  saved,
  projects,
  project,
  onChoose,
}: {
  saved: ViewRow[];
  projects: Project[];
  project: Project | undefined;
  onChoose: (group: string, item: PaletteItem, found: boolean) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const found = useFound(project, typed);
  const place = usePlace();
  const session = useSession();
  const online = useOnline();
  // What the palette lists is fixed as it opens, so nothing moves under a reader about to press Enter.
  const builtIn = useShownBuiltInViews(builtInViews, project?.id);
  const [fixed] = useState(() => ({ registered: registeredGroups(), saved, place, builtIn }));
  const go = (to: NavigateOptions) => () => navigate(to);
  const drafts = useQuery(openDrafts).data?.items ?? noDrafts;
  const keyed = useMemo(() => projectKeys(projects), [projects]);
  // What needs the reader leads, as Claude puts a pending approval first; then the current row's
  // own actions.
  const offered = [
    ...attentionGroup(drafts, keyed, go),
    ...fixed.registered,
    ...builtInGroups({
      project,
      projects,
      saved: fixed.saved,
      builtIn: fixed.builtIn,
      place: fixed.place,
      session,
      online,
      go,
    }),
  ];
  const recent = typed === "" ? recentGroup(offered) : { taken: new Set<string>() };
  const groups: PaletteGroup[] = [
    ...(recent.group ? [recent.group] : []),
    ...offered
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => !recent.taken.has(recentKey(g.value, i.value))),
      }))
      .filter((g) => g.items.length > 0),
    ...(project && found.group ? [found.group] : []),
  ];
  const choose = (group: PaletteGroup, chosen: PaletteItem) => {
    const was = recentAt(chosen.value);
    if (was) onChoose(was.group, was.item, was.found);
    else onChoose(group.value, chosen, !!group.unfiltered);
  };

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
              {(choice: PaletteItem) => (
                <PaletteRow
                  key={choice.value}
                  choice={choice}
                  icon={choice.icon ?? group.icon}
                  onChoose={() => choose(group, choice)}
                />
              )}
            </CommandCollection>
          </CommandGroup>
        )}
      </CommandList>
      <CommandEmpty>{found.searching || found.failed ? "" : "Nothing matches."}</CommandEmpty>
      {found.failed && (
        <div className="border-t p-3">
          <ErrorMessage error={found.failed} />
        </div>
      )}
      <p role="status" className="sr-only">
        {found.count}
      </p>
    </Command>
  );
}

/** A recent choice by its value under Recent. */
const recentAt = (value: string) =>
  recents.find((r) => `recent:${recentKey(r.group, r.item.value)}` === value);

/**
 * One item: its icon, its label, a quieter detail or why it is disabled, any marks, and from 768 px
 * the key that does it on the page, or a check on the choice in force.
 */
function PaletteRow({
  choice,
  icon: Icon,
  onChoose,
}: {
  choice: PaletteItem;
  icon: LucideIcon | undefined;
  onChoose: () => void;
}) {
  const disabled = choice.enabled === false;
  const detail = disabled ? choice.disabledReason : choice.detail;
  const hint = choice.key ?? choice.hint;
  return (
    <CommandItem
      value={choice}
      disabled={disabled}
      aria-current={choice.current || undefined}
      onClick={onChoose}
      className={cn("max-md:min-h-11", disabled && "data-disabled:opacity-100")}
    >
      {Icon && <Icon aria-hidden className="text-muted-foreground" />}
      <span className={cn("shrink-0", disabled && "text-muted-foreground")}>{choice.label}</span>
      {detail && <span className="min-w-0 truncate text-muted-foreground">{detail}</span>}
      {choice.marks && (
        <span className="flex shrink-0 items-baseline gap-1 text-xs text-muted-foreground">
          {choice.marks}
        </span>
      )}
      {hint && <KeyHint bound={hint} className="ml-auto max-md:hidden" />}
      {choice.current && <CheckIcon aria-hidden className="ml-auto" />}
    </CommandItem>
  );
}

/** What the group says while the next search is read, offline or not. */
const waiting = (searching: boolean, paused: boolean) =>
  searching ? (paused ? "Waiting for a connection" : "Searching") : undefined;

/** How many cases the search found, said once it has. */
const matches = (total: number) => `${total} ${total === 1 ? "case matches" : "cases match"}`;

/** The cases found, under "Matching cases", each with the marks its list row shows. */
const matching = (
  project: Project,
  rows: CaseListItem[],
  navigate: ReturnType<typeof useNavigate>,
  status: string | undefined,
): PaletteGroup => ({
  value: "Matching cases",
  icon: FileTextIcon,
  unfiltered: true,
  status,
  items: rows.map((row) =>
    goes(
      `case:${row.id}`,
      `Case ${row.number}`,
      () =>
        navigate({
          to: "/projects/$projectSlug/cases/$caseId",
          params: { projectSlug: project.slug, caseId: row.id },
        }),
      { detail: row.title, marks: caseMarks(row, false) },
    ),
  ),
});

const none: CaseListItem[] = [];
const noViews: ViewRow[] = [];

/**
 * The cases of the Project the case list's own search finds for `typed` (`list-cases` with `q`,
 * sent a moment after the last key), under "Matching cases", last; while the next search is read,
 * the group says so in place of the cases found for the last one, which cannot be chosen.
 */
function useFound(project: Project | undefined, typed: string) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const navigate = useNavigate();
  const search = listInput(project?.id ?? "", { q, limit: 10 });
  const found = useInfiniteQuery({
    ...cases.infiniteListOptions(search),
    enabled: !!project && q !== "",
  });
  // Pending covers a search waiting for a connection as well as one on its way.
  const searching = typed !== "" && (typed !== q || found.isPending);
  // Nothing found for an earlier search can be chosen for this one; the store keeps each current.
  const rows = useStoredRows("case", (!searching && found.data?.pages[0]?.items) || none, {
    params: search,
  }).rows;
  const failed = typed !== "" && !searching ? found.error : null;
  const answered = typed !== "" && !searching && found.data;
  const shown = project && typed !== "" && (rows.length > 0 || searching);
  return {
    group: shown
      ? matching(project, rows, navigate, waiting(searching, found.isPaused))
      : undefined,
    searching,
    failed,
    count: answered ? matches(found.data?.pages[0]?.total ?? 0) : "",
  };
}
