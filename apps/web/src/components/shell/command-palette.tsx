import type { CaseListItem, ViewRow } from "@ofrecord/schemas";
import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { Button } from "@ofrecord/ui/components/button";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ofrecord/ui/components/command";
import { useSidebar } from "@ofrecord/ui/components/sidebar";
import { useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { rankGroups } from "@ofrecord/ui/lib/command-score";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { type NavigateOptions, useMatch, useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  FileTextIcon,
  ListIcon,
  type LucideIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  UserIcon,
  WorkflowIcon,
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
import { KeyTip } from "@/components/key-tip";
import { useFoundRecords } from "@/components/shell/matching-records";
import { useTabBar } from "@/hooks/use-tab-bar";
import {
  type DraftSummary,
  draftLabel,
  draftLink,
  openDrafts,
  subjectWords,
} from "@/lib/act-drafts";
import {
  type Action,
  bind,
  GO_KEYS,
  NEW_CASE_KEY,
  nearestFirst,
  ofCurrentRow,
  registered,
  writesLast,
} from "@/lib/actions";
import type { Output } from "@/lib/api";
import {
  builtInViews,
  caseQuery,
  firstView,
  openView,
  SEARCH_MS,
  searchOf,
  viewFrom,
} from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { type StartableGroup, useStartableAcross } from "@/lib/intake";
import { useNativeMeetings } from "@/lib/meetings";
import { newCaseOffProject, newCaseOver } from "@/lib/new-case";
import { useOnline } from "@/lib/online";
import { openState } from "@/lib/open-state";
import { apple } from "@/lib/platform";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { recall } from "@/lib/remembered";
import { useStoredRows } from "@/lib/replica";
import { managesDefinitions, mayStartCase, type Session, useSession } from "@/lib/session";
import {
  ALL_SECTIONS,
  SETTINGS_SECTIONS,
  sectionActions,
  sectionsFor,
} from "@/lib/settings-sections";
import { useShownBuiltInViews } from "@/lib/shown-views";
import { caseSearchOptions, organizationProcessList, type Project } from "@/lib/tables";

type OrganizationProcess = Output<"list-organization-processes">["items"][number];

import { counted, noun } from "@/lib/format";
import { useViewRows, viewList } from "@/lib/views";

/**
 * An action as the palette lists it, `value` its key within its group; a case found in another
 * Project names it (`project`), as its list rows do.
 */
type PaletteItem = Action & {
  value: string;
  project?: ProjectKey | undefined;
  /** The detail is for the eye alone, since a status region says it once already. */
  detailSeen?: boolean;
};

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
  /** Last whatever is typed. */
  trailing?: boolean;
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

/** Whether this is drawn inside the signed-in shell, which holds the palette. */
export const useInShell = () => useContext(PaletteContext);

const palette = openState();
const setOpen = palette.setOpen;

/** Opens the palette, as the sidebar's Search does. */
export const openPalette = () => setOpen(true);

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

/**
 * Opens the palette: in a phone's document toolbar, and, with `header`, at the end of the page
 * header only where neither the sidebar's Search nor the phone's tab bar is shown, so one control
 * at a time offers it.
 */
export function PaletteButton({
  className,
  header = false,
}: {
  className?: string | undefined;
  header?: boolean;
}) {
  if (!useContext(PaletteContext)) return null;
  return header ? (
    <HeaderPaletteButton className={className} />
  ) : (
    <PaletteControl className={className} />
  );
}

function HeaderPaletteButton({ className }: { className?: string | undefined }) {
  const { isMobile, open } = useSidebar();
  // On a phone the tab bar's Search offers it where the bar shows (wave 7, D-9, SHE-X4).
  const tabBar = useTabBar();
  return (open && !isMobile) || tabBar ? null : <PaletteControl className={className} />;
}

function PaletteControl({ className }: { className?: string | undefined }) {
  return (
    <KeyTip label="Search or go to" bound={PALETTE_KEY}>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Search or go to"
        onClick={() => setOpen(true)}
        className={cn("max-md:size-11", className)}
      >
        <SearchIcon aria-hidden />
      </Button>
    </KeyTip>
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
  const chose = useRef(false);
  useEffect(() => () => setOpen(false), []);
  // Its own history entry, so Back closes it, a phone's back gesture too (CT-7). A chosen item runs
  // once the palette has closed; one that goes somewhere or opens a layer waits, in the layer
  // history, until the palette's entry is gone, so it goes from the page's own entry.
  useLayerEntry(isOpen, () => setOpen(false));

  return (
    <PaletteContext.Provider value={true}>
      {children}
      <CommandDialog
        title="Search or go to"
        open={isOpen}
        onOpenChange={setOpen}
        // A choice places focus itself, so the dialog does not put it back first: an action that
        // opens a new card has its field focused, not the control focused before (N5).
        finalFocus={() => !chose.current}
        onOpenChangeComplete={async (open: boolean) => {
          // Read as the popup leaves, after this, so kept until the next opening.
          chose.current = !open && chosen.current !== null;
          const item = chosen.current;
          chosen.current = null;
          await item?.run();
          // Once what the choice drew has taken focus, if it took none, the page's heading does;
          // a frame on, so a card the choice opened focuses its field first (N5).
          if (item)
            requestAnimationFrame(() => {
              if (document.activeElement === document.body) focusShown(null);
            });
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
    onNew: !!matchRoute({ to: "/projects/$projectSlug/cases/new" }) || !!matchRoute({ to: "/new" }),
    /** On a Project's page, where New case starts in that Project. */
    onProject: !!matchRoute({ to: "/projects/$projectSlug", fuzzy: true }),
    /** The settings section shown, which the palette leaves out. */
    section: ALL_SECTIONS.find((s) => matchRoute({ to: SETTINGS_SECTIONS[s].path, fuzzy: true })),
  };
}
type Place = ReturnType<typeof usePlace>;

/** A palette item that goes somewhere, anywhere in the app. */
const goes = (id: string, label: string, run: () => unknown, more: Partial<Action> = {}) =>
  item({ id, label, scope: "global", kind: "navigate", run, ...more });

/**
 * The settings sections the reader may go to, but the one shown, from the one map the settings
 * area reads (`SETTINGS_SECTIONS`), each found by its keywords; and each section's page action the
 * reader may take, which opens the section with its form.
 */
function settingsItems(
  session: Session,
  place: Place,
  native: boolean,
  go: (to: NavigateOptions) => () => unknown,
) {
  const sections = sectionsFor(session, native)
    .filter((section) => place.section !== section)
    .map((section) =>
      goes(`settings:${section}`, section, go({ to: SETTINGS_SECTIONS[section].path }), {
        keywords: ["settings", ...SETTINGS_SECTIONS[section].keywords],
        ...(section === sectionsFor(session, native)[0] ? { hint: GO_KEYS.settings } : {}),
      }),
    );
  // Each section's page action, as its header offers it (wave 7, SET-X1): Invite people opens
  // Members with its invite form, New project the projects with theirs, and so on.
  // The section shown offers its own action itself, with its key, so it is not listed twice.
  const actions = sectionActions(session, native)
    .filter(({ section }) => place.section !== section)
    .map(({ section, action }) =>
      goes(
        "invite" in action.search ? "invite" : `settings-action:${section}`,
        action.label,
        go({ to: SETTINGS_SECTIONS[section].path, search: action.search } as NavigateOptions),
        { keywords: [...action.keywords] },
      ),
    );
  return [...sections, ...actions];
}

/**
 * New case, on a Project's page in that Project when the reader may start one there, else across
 * the Projects (CMP-8), never on a new case page; and, typed, on any page, each process the reader
 * may start is its own way in, as ServiceNow's catalog search finds an item by name: "New Purchase
 * request" in its Project.
 */
function createItems({
  project,
  projects,
  session,
  place,
  startable,
  typed,
  go,
}: {
  project: Project | undefined;
  projects: Project[];
  session: Session;
  place: Place;
  startable: StartableGroup[];
  typed: string;
  go: (to: NavigateOptions) => () => unknown;
}) {
  const here = place.onProject && project && mayStartCase(session, project) ? project : undefined;
  // C does New case everywhere but in the settings, whose C is the section's own action.
  const keyHint = place.section ? {} : { hint: NEW_CASE_KEY };
  const create = place.onNew
    ? []
    : here
      ? [
          goes(
            "new-case",
            "New case",
            // The form, where the case is started; the palette sends no command.
            go(newCaseOver(here.slug) as NavigateOptions),
            { detail: here.name, keywords: ["new", "start", "create"], ...keyHint },
          ),
        ]
      : projects.some((p) => mayStartCase(session, p))
        ? [
            goes(
              "new-case",
              "New case",
              go(
                newCaseOffProject(startable, {
                  organizationId: session.organization.id,
                  lastProject: recall(session, "project"),
                }) as NavigateOptions,
              ),
              {
                keywords: ["new", "start", "create"],
                ...keyHint,
              },
            ),
          ]
        : [];
  const byProcess = typed
    ? startable.flatMap((g) =>
        g.processes.map((p) =>
          goes(
            `new-case:${g.project.id}:${p.id}`,
            `New ${p.name}`,
            go({
              to: "/projects/$projectSlug/cases/new",
              params: { projectSlug: g.project.slug },
              search: { process: p.slug },
            }),
            {
              detail: p.description ? `${g.project.name} · ${p.description}` : g.project.name,
              keywords: ["new", "start", "create", "case", g.project.name],
            },
          ),
        ),
      )
    : [];
  return [...create, ...byProcess];
}

/**
 * Typed, each process of a project the reader may define (authoring A11), as Linear's palette
 * opens any team's workflow settings by name: "Open Purchase request process" and "Edit Purchase
 * request", from the one read of every project's processes; nothing until something is typed.
 */
function processGroup(
  processes: readonly OrganizationProcess[],
  projects: Project[],
  session: Session,
  typed: string,
  go: (to: NavigateOptions) => () => unknown,
): PaletteGroup[] {
  if (!typed) return [];
  const items = processes.flatMap((p) => {
    const project = projects.find((q) => q.id === p.project_id && !q.archived_at);
    if (!project || p.archived_at || !managesDefinitions(session, project.id)) return [];
    const params = { projectSlug: project.slug, processSlug: p.slug };
    const more = { detail: project.name, keywords: ["process", "definition", project.name] };
    // Edit first: changing how it runs is why a definer looks a process up by name.
    return [
      goes(
        `process-edit:${p.id}`,
        `Edit ${p.name}`,
        go({ to: "/projects/$projectSlug/processes/$processSlug/edit", params }),
        { ...more, keywords: [...more.keywords, "edit", "change"] },
      ),
      goes(
        `process:${p.id}`,
        `Open ${p.name} process`,
        go({ to: "/projects/$projectSlug/processes/$processSlug", params }),
        more,
      ),
    ];
  });
  return items.length ? [{ value: "Processes", icon: WorkflowIcon, items }] : [];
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
  native,
  startable,
  typed,
  go,
}: {
  project: Project | undefined;
  projects: Project[];
  /** What the reader may start across the Projects (`startableAcross`). */
  startable: StartableGroup[];
  /** What is typed in the field, under which each process is offered by name. */
  typed: string;
  saved: ViewRow[];
  /** The built-in Views the Project's list shows now. */
  builtIn: typeof builtInViews;
  place: Place;
  session: Session;
  online: boolean;
  /** Whether OfRecord's own meetings are on, which show the Calendar settings. */
  native: boolean;
  go: (to: NavigateOptions) => () => unknown;
}): PaletteGroup[] {
  const listShown = (p: Project) => place.list?.params.projectSlug === p.slug;
  const current = project && listShown(project) && place.list && viewFrom(place.list.search, saved);
  const views = [
    ...builtIn,
    ...saved.map((row) => ({ id: row.id, name: row.name, search: searchOf(row) })),
  ];
  const create = createItems({ project, projects, session, place, startable, typed, go });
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
        ...settingsItems(session, place, native, go),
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
const noProcesses: OrganizationProcess[] = [];
/** Every project's processes, as one read lists them, which the palette offers by name typed. */
const useOrganizationProcesses = () => useQuery(organizationProcessList).data?.items ?? noProcesses;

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

/**
 * The groups in the order shown, and when the first item is highlighted. As the palette opens the
 * first item is highlighted and Enter takes it, so nothing that writes comes first (`writesLast`);
 * once something is typed, the best match leads, whatever it does.
 */
function leading(listed: PaletteGroup[], typed: string) {
  if (typed !== "") return { groups: listed, highlight: "always" as const };
  const { groups, safe } = writesLast(listed);
  return { groups, highlight: safe ? ("always" as const) : ("typed" as const) };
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
  const [query, setTyped] = useState("");
  // The groups' order as shown when an arrow first moved the highlight since the last key typed:
  // it holds, and what arrives after comes below it, so no row moves under the reader (D-8, Slack's
  // rule). A key typed lets it go.
  const [hold, setHold] = useState<string[]>();
  const setQuery = (next: string) => {
    setTyped(next);
    setHold(undefined);
  };
  const typed = query.trim();
  const keyed = useMemo(() => projectKeys(projects), [projects]);
  const found = useFound(projects, keyed, typed);
  const records = useFoundRecords(project, projects, typed);
  const place = usePlace();
  const session = useSession();
  const online = useOnline();
  const native = useNativeMeetings();
  // What the palette lists is fixed as it opens, so nothing moves under a reader about to press Enter.
  const builtIn = useShownBuiltInViews(builtInViews, project?.id);
  const [fixed] = useState(() => ({ registered: registeredGroups(), saved, place, builtIn }));
  // With rows selected, the palette opens on them, named in a chip ("4 cases") and offering only
  // what acts on them, as Linear's does; Backspace in the empty field lets them go (wave 7, CL-3).
  const target = selectionTarget(fixed.registered);
  const [scoped, setScoped] = useState(target !== undefined);
  const go = (to: NavigateOptions) => () => navigate(to);
  const drafts = useQuery(openDrafts).data?.items ?? noDrafts;
  const startable = useStartableAcross(projects);
  const definable = useOrganizationProcesses();
  // What needs the reader leads, as Claude puts a pending approval first; then the current row's
  // own actions.
  const offered = scoped
    ? onSelection(fixed.registered)
    : [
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
          native,
          startable,
          typed,
          go,
        }),
        ...processGroup(definable, projects, session, typed, go),
      ];
  const recent = typed === "" && !scoped ? recentGroup(offered) : { taken: new Set<string>() };
  const listed: PaletteGroup[] = [
    ...(recent.group ? [recent.group] : []),
    ...offered
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => !recent.taken.has(recentKey(g.value, i.value))),
      }))
      .filter((g) => g.items.length > 0),
    ...(!scoped && found.group ? [found.group] : []),
    // Records found by name beside the cases (wave 7), then the way to every case found.
    ...(!scoped && records.group ? [records.group] : []),
    ...(typed && !scoped ? [searchAll(typed, go, found, records)] : []),
  ];
  const { groups, highlight } = leading(listed, typed);
  const choose = (group: PaletteGroup, chosen: PaletteItem) => {
    const was = recentAt(chosen.value);
    if (was) onChoose(was.group, was.item, was.found);
    else onChoose(group.value, chosen, !!group.unfiltered);
  };

  return (
    <Command
      items={groups}
      value={query}
      onValueChange={setQuery}
      hold={hold}
      highlight={highlight}
    >
      {scoped && target && (
        <div className="flex px-3 pt-3">
          <span
            id="palette-target"
            className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
          >
            {target}
          </span>
        </div>
      )}
      <CommandInput
        aria-label="Search or go to"
        // What is typed is searched for, so it may be no longer than a search (G-7).
        maxLength={SEARCH_QUERY_MAX}
        placeholder={scoped ? "Act on the rows selected" : "Search or go to"}
        aria-describedby={scoped ? "palette-target" : undefined}
        onKeyDown={(event) => {
          if (scoped && event.key === "Backspace" && query === "") setScoped(false);
          // A list of writes alone, its field empty, takes no Enter until an arrow chose a row:
          // a highlight left from a query typed and cleared is not the reader's choice.
          if (event.key === "Enter" && highlight === "typed" && !hold) {
            event.preventBaseUIHandler();
            event.preventDefault();
          }
          if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !hold)
            // The groups with rows shown; one still searching holds no place, so its rows arrive below.
            setHold(
              rankGroups(groups, query)
                .filter((g) => g.items.length > 0)
                .map((g) => g.value),
            );
        }}
      >
        <Button
          variant="ghost"
          size="touch"
          className="-mr-3 md:hidden"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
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
      {found.failed && (
        <div className="border-t p-3">
          <ErrorMessage error={found.failed} />
        </div>
      )}
      <p role="status" className="sr-only">
        {statusOf(found.count, records)}
      </p>
    </Command>
  );
}

/** What the rows selected are, as the actions on them name them ("4 cases"), or none. */
const selectionTarget = (registered: PaletteGroup[]) =>
  registered.flatMap((g) => g.items).find((i) => i.scope === "selection" && i.target)?.target;

/** The registered groups, each with only its actions on the rows selected. */
const onSelection = (registered: PaletteGroup[]) =>
  registered
    .map((g) => ({ ...g, items: g.items.filter((i) => i.scope === "selection") }))
    .filter((g) => g.items.length > 0);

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
      {choice.project && (
        <span aria-hidden title={choice.project.name} className="shrink-0 text-muted-foreground">
          {choice.project.key}
        </span>
      )}
      <span className={cn("shrink-0", disabled && "text-muted-foreground")}>
        {choice.label}
        {choice.project && <span className="sr-only"> in {choice.project.name}</span>}
      </span>
      {detail && (
        <span
          aria-hidden={choice.detailSeen || undefined}
          className="min-w-0 truncate text-muted-foreground"
        >
          {detail}
        </span>
      )}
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

/** What the search row says when the search found nothing. */
const NO_CASES = "No cases match";

/** How many cases the search found, said once it has. */
const matches = (total: number) =>
  total === 0 ? NO_CASES : `${counted(total, "case")} ${noun(total, "matches", "match")}`;

/** What the status says the search found: the cases, then the records the Project holds. */
const statusOf = (cases: string, records: FoundRecords) => {
  const n = records.everywhere;
  return n ? `${cases}. ${counted(n, "record")} ${noun(n, "matches", "match")}` : cases;
};

/** The palette's records found, as `useFoundRecords` answers them. */
type FoundRecords = ReturnType<typeof useFoundRecords>;

/** What the search row says when the search found nothing, cases or records. */
const NOTHING = "Nothing matches";

/**
 * The last row whenever something is typed, as Slack's "Show results for" and Linear's "Go to
 * advanced search": every case and record across the Projects that the search finds, on the search
 * page (records-lists RL-10), opened on its Records tab where only records matched.
 */
const searchAll = (
  typed: string,
  go: (to: NavigateOptions) => () => unknown,
  cases: { answered: boolean; none: boolean },
  records: FoundRecords,
): PaletteGroup => {
  // Said by the count the search page would give, across every Project (review S4); unknown
  // while it is read, which says nothing.
  const anyRecords = !!records.everywhere;
  const noCases = cases.answered && cases.none;
  const onlyRecords = noCases && anyRecords;
  const nothing = noCases && records.everywhere === 0;
  return {
    value: "Search",
    icon: SearchIcon,
    unfiltered: true,
    trailing: true,
    items: [
      goes(
        `search:${typed}`,
        `Search everything for ${typed}`,
        go({ to: "/search", search: { q: typed, ...(onlyRecords ? { type: "records" } : {}) } }),
        // Once the search found nothing, it says so, as Linear's "No results found"; the status
        // region says it to a screen reader, so the row's words say it to the eye alone.
        { keywords: [typed], ...(nothing ? { detail: NOTHING, detailSeen: true } : {}) },
      ),
    ],
  };
};

/**
 * The cases found, under "Matching cases", each with the marks its list row shows, led by its
 * Project's key where the reader sees several, as the Inbox's rows are.
 */
const matching = (
  projects: Project[],
  keyed: ReadonlyMap<string, ProjectKey>,
  rows: CaseListItem[],
  navigate: ReturnType<typeof useNavigate>,
  status: string | undefined,
): PaletteGroup => ({
  value: "Matching cases",
  icon: FileTextIcon,
  unfiltered: true,
  status,
  items: rows.flatMap((row) => {
    const project = projects.find((p) => p.id === row.project_id);
    if (!project) return [];
    return [
      {
        ...goes(
          `case:${row.id}`,
          `Case ${row.number}`,
          () =>
            navigate({
              to: "/projects/$projectSlug/cases/$caseId",
              params: { projectSlug: project.slug, caseId: row.id },
            }),
          { detail: row.title, marks: caseMarks(row) },
        ),
        project: keyed.get(project.id),
      },
    ];
  }),
});

const none: CaseListItem[] = [];
const noViews: ViewRow[] = [];

/** How many cases the palette shows at most, the best of every Project's. */
const FOUND = 10;

/**
 * The cases the search finds in every Project the reader can read, ranked as one list by the
 * server (`search-cases`, sent a moment after the last key), under "Matching cases"; while the next
 * search is read, the group says so in place of the cases found for the last one, which cannot be
 * chosen.
 */
function useFound(projects: Project[], keyed: ReadonlyMap<string, ProjectKey>, typed: string) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const navigate = useNavigate();
  const found = useQuery({ ...caseSearchOptions(caseQuery(q) || " ", FOUND), enabled: q !== "" });
  // Pending covers a search waiting for a connection as well as one on its way.
  const searching = typed !== "" && (typed !== q || found.isPending);
  // Nothing found for an earlier search can be chosen for this one; the store keeps each current.
  const rows = useStoredRows("case", (!searching && found.data?.items) || none).rows;
  const failed = typed !== "" && !searching ? found.error : null;
  const answered = typed !== "" && !searching && found.data;
  const shown = typed !== "" && (rows.length > 0 || searching);
  return {
    group: shown
      ? matching(projects, keyed, rows, navigate, waiting(searching, found.isPaused))
      : undefined,
    searching,
    failed,
    count: answered ? matches(found.data?.total ?? 0) : "",
    answered: !!answered,
    none: !!answered && found.data?.total === 0,
  };
}
