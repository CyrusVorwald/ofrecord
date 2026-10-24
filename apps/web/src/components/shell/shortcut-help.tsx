import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@ofrecord/ui/components/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { useSidebar } from "@ofrecord/ui/components/sidebar";
import { Link, type NavigateOptions, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { KeyboardIcon, PanelLeftIcon, SearchIcon } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { KeyHint } from "@/components/key-hint";
import { textLink } from "@/components/tab-link";
import {
  type Action,
  type ActionKey,
  type ActionScope,
  bind,
  GO_KEYS,
  heard,
  keyParts,
  NEW_CASE_KEY,
  ofCurrentRow,
  registered,
  SIDEBAR_KEY,
  setSingleKeys,
  useActions,
  useSingleKeys,
} from "@/lib/actions";
import { firstView } from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { newCaseOver, useNewCaseOffProject } from "@/lib/new-case";
import { openState } from "@/lib/open-state";
import { apple } from "@/lib/send-keys";
import { mayStartCase, type Session, seesSettings } from "@/lib/session";
import type { Project } from "@/lib/tables";
import { PALETTE_KEY } from "./command-palette";

const help = openState();
const setOpen = help.setOpen;

/** "?", which opens the help from anywhere but a field, as the sidebar's button names it. */
export const HELP_KEY = bind("?");

/** Opens the help, as "?" does: the sidebar's button and the Organization's menu. */
export const openShortcutHelp = () => setOpen(true);

const headings: Record<ActionScope, string> = {
  global: "Anywhere",
  page: "On this page",
  row: "On the current row",
  selection: "On the rows selected",
  requirement: "On the open requirement",
};

/** One line of the help: what a key does, and every key that does it. */
interface HelpLine {
  label: string;
  keys: ActionKey[];
}

/**
 * Every key the page and the app answer now, under where it applies, each action once with all
 * its keys, in the order they were registered, the innermost first.
 */
export function helpSections(actions: Action[]): { heading: string; lines: HelpLine[] }[] {
  const sections = new Map<ActionScope, Map<string, HelpLine>>(
    (Object.keys(headings) as ActionScope[]).map((scope) => [scope, new Map()]),
  );
  const keyOf = (key: ActionKey) => keyParts(key).join(" ");
  // A key a higher-ranked action answers here is that action's, so the lower one is not listed:
  // C on a case list or a settings page is the page's, not New case's, and the editor's Undo, not
  // the toasts' it outranks (S3).
  const outranked = (action: Action, key: ActionKey) =>
    actions.some(
      (other) =>
        other.key && keyOf(other.key) === keyOf(key) && (other.rank ?? 0) > (action.rank ?? 0),
    );
  for (const action of actions) {
    const { key } = action;
    const lines = sections.get(action.scope);
    if (!(key && lines && ofCurrentRow(action)) || outranked(action, key)) continue;
    const line = lines.get(action.label) ?? { label: action.label, keys: [] };
    const shown = keyParts(key).join(" ");
    if (!line.keys.some((k) => keyParts(k).join(" ") === shown)) line.keys.push(key);
    lines.set(action.label, line);
  }
  return [...sections]
    .filter(([, lines]) => lines.size > 0)
    .map(([scope, lines]) => ({ heading: headings[scope], lines: [...lines.values()] }));
}

/**
 * The lines of `sections` whose words or keys hold `typed`, however written; the sections left
 * with none are left out.
 */
export function matchingLines(
  sections: { heading: string; lines: HelpLine[] }[],
  typed: string,
): { heading: string; lines: HelpLine[] }[] {
  const words = typed.trim().toLowerCase();
  if (!words) return sections;
  const matches = (line: HelpLine) =>
    [line.label, ...line.keys.map((key) => keyParts(key).join(" "))].some((text) =>
      text.toLowerCase().includes(words),
    );
  return sections
    .map((section) => ({ ...section, lines: section.lines.filter(matches) }))
    .filter((section) => section.lines.length > 0);
}

/** Ctrl or Cmd with "/", Linear's key for its shortcuts, beside "?". */
const HELP_MOD_KEY = bind("/", {
  mod: true,
  display: apple ? "⌘/" : "Ctrl /",
  aria: apple ? "Meta+/" : "Control+/",
});

/** Escape, which every menu and dialog hears for itself. */
const closeLayer: Action = {
  id: "close-layer",
  label: "Close a menu or a dialog",
  key: bind("Escape", { local: true }),
  scope: "global",
  kind: "focus",
  run: () => {},
};

/**
 * C for New case from any page whose own C does nothing else (CMP-8), below a page's C by rank: on
 * a Project's page in that Project, as the sidebar's New case starts there, else across the
 * Projects (`/new`). Offered only to a reader who may start cases somewhere.
 */
function newCaseKey(
  session: Session,
  project: Project | undefined,
  projects: Project[],
  go: (to: NavigateOptions) => unknown,
  offProject: () => Promise<NavigateOptions>,
): Action[] {
  const here = project && mayStartCase(session, project) ? project : undefined;
  if (!here && !projects.some((p) => mayStartCase(session, p))) return [];
  return [
    {
      id: "new-case-key",
      label: here ? `New case in ${here.name}` : "New case",
      key: NEW_CASE_KEY,
      rank: -1,
      scope: "global",
      kind: "navigate",
      run: () =>
        here ? go(newCaseOver(here.slug) as NavigateOptions) : offProject().then((to) => go(to)),
    },
  ];
}

/** What G then H is called: the place it goes, where that has a line of its own, else Go home. */
const homeLabel = (session: Session) =>
  session.home.kind === "inbox"
    ? "Go to Inbox"
    : session.home.kind === "work"
      ? "Go to My work"
      : "Go home";

/**
 * `[` folds the sidebar and unfolds it, as Linear's "Collapse navigation sidebar"; on a phone it
 * opens and closes the sheet, as the header's toggle does. The sidebar folds only by the person's
 * act (owner, 22 October). Focus in the sidebar as it folds goes to the page's content, since the
 * folded sidebar is inert.
 */
function sidebarAction({
  isMobile,
  open,
  openMobile,
  toggleSidebar,
}: ReturnType<typeof useSidebar>): Action {
  const shown = isMobile ? openMobile : open;
  return {
    id: "toggle-sidebar",
    label: shown ? "Collapse sidebar" : "Expand sidebar",
    group: "Navigation",
    icon: PanelLeftIcon,
    keywords: ["hide", "show", "sidebar", "navigation"],
    key: SIDEBAR_KEY,
    scope: "global",
    kind: "focus",
    run: () => {
      const inSidebar = document.activeElement?.closest('[data-slot="sidebar"]');
      toggleSidebar();
      if (shown && inSidebar) requestAnimationFrame(() => focusShown(null));
    },
  };
}

/**
 * The keys of the whole app, registered by the shell: ? for this help, G then W for My work, G then
 * S for Settings, G then C for the cases of the Project shown, and Ctrl or Cmd with K, which the palette hears itself.
 * Renders the help.
 */
export function GlobalKeys({
  project,
  projects,
  session,
}: {
  project: Project | undefined;
  projects: Project[];
  session: Session;
}) {
  const navigate = useNavigate();
  const onProject = !!useMatchRoute()({ to: "/projects/$projectSlug", fuzzy: true });
  const singleKeys = session.member?.single_key_shortcuts ?? true;
  useEffect(() => setSingleKeys(singleKeys), [singleKeys]);
  const sidebar = useSidebar();
  const offProject = useNewCaseOffProject(session, projects);
  useActions(
    useMemo(() => {
      // Focus a page left on its body goes to its content.
      const arrive = () => {
        if (document.activeElement === document.body) focusShown(null);
      };
      return [
        {
          id: "help",
          label: "Keyboard shortcuts",
          group: "Help",
          icon: KeyboardIcon,
          keywords: ["keys", "shortcuts", "help"],
          key: HELP_KEY,
          scope: "global",
          kind: "focus",
          run: () => setOpen(true),
        },
        {
          id: "help-mod",
          label: "Keyboard shortcuts",
          key: HELP_MOD_KEY,
          scope: "global",
          kind: "focus",
          run: () => setOpen(true),
        },
        {
          id: "palette",
          label: "Search or go to",
          key: PALETTE_KEY,
          scope: "global",
          kind: "focus",
          run: () => {},
        },
        {
          id: "go-inbox",
          label: "Go to Inbox",
          key: GO_KEYS.inbox,
          scope: "global",
          kind: "navigate",
          run: () => navigate({ to: "/inbox" }).then(arrive),
        },
        {
          id: "go-work",
          label: "Go to My work",
          key: GO_KEYS.work,
          scope: "global",
          kind: "navigate",
          run: () => navigate({ to: "/work" }).then(arrive),
        },
        {
          id: "go-home",
          // Where home is the Inbox or My work, its line in the help is that place's, with both
          // keys (G then I or G then H), not a second line that goes to the same page.
          label: homeLabel(session),
          key: GO_KEYS.home,
          scope: "global",
          kind: "navigate",
          keywords: ["home", "start page"],
          run: () => navigate({ to: "/" }).then(arrive),
        },
        ...(seesSettings(session)
          ? [
              {
                id: "go-settings",
                label: "Go to Settings",
                key: GO_KEYS.settings,
                scope: "global" as const,
                kind: "navigate" as const,
                run: () => navigate({ to: "/settings" }).then(arrive),
              },
            ]
          : []),
        ...(project
          ? [
              {
                id: "go-cases",
                label: `Go to cases in ${project.name}`,
                key: GO_KEYS.cases,
                scope: "global" as const,
                kind: "navigate" as const,
                run: () =>
                  navigate({
                    to: "/projects/$projectSlug/cases",
                    params: { projectSlug: project.slug },
                    search: firstView,
                  }).then(arrive),
              },
            ]
          : []),
        ...newCaseKey(
          session,
          onProject ? project : undefined,
          projects,
          (to) => navigate(to).then(arrive),
          offProject,
        ),
        sidebarAction(sidebar),
        closeLayer,
      ];
    }, [project, projects, navigate, session, onProject, sidebar, offProject]),
  );
  return <ShortcutHelp />;
}

/**
 * The keys, in a dialog `?` or Ctrl or Cmd with "/" opens from anywhere but a field, a dialog, or a
 * menu (Linear's and Gmail's); what it lists is read as it opens. Its search field takes focus and
 * keeps the lines whose words or keys hold what is typed, as Linear's "Search shortcuts" does.
 * Escape closes it and returns focus to where it was.
 */
function ShortcutHelp() {
  const isOpen = help.useOpen();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => () => setOpen(false), []);
  return (
    <Dialog open={isOpen} onOpenChange={setOpen}>
      {/* It scrolls whole where the keys overflow, its close control the stop that scrolls it. */}
      <DialogContent
        initialFocus={field}
        className="flex max-h-160 flex-col gap-4 overflow-y-auto sm:max-w-lg max-md:max-h-dvh"
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
        </DialogHeader>
        {isOpen && <HelpBody field={field} />}
      </DialogContent>
    </Dialog>
  );
}

function HelpBody({ field }: { field: RefObject<HTMLInputElement | null> }) {
  const singleKeys = useSingleKeys();
  // With single keys off, only the keys held with a modifier are listed, since only they act (KB-7).
  const [sections] = useState(() => helpSections(heard(registered().flat(), singleKeys)));
  const [typed, setTyped] = useState("");
  const shown = matchingLines(sections, typed);
  return (
    <div className="flex flex-col gap-5">
      {!singleKeys && (
        <p className="text-sm text-muted-foreground">
          Single-key shortcuts are off.{" "}
          <Link to="/settings/preferences" onClick={() => setOpen(false)} className={textLink}>
            Turn them on in Preferences
          </Link>
          .
        </p>
      )}
      <InputGroup className="max-md:h-11">
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={field}
          type="search"
          aria-label="Search shortcuts"
          placeholder="Search shortcuts"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </InputGroup>
      {shown.length === 0 && (
        <p role="status" className="text-sm text-muted-foreground">
          No shortcuts match.
        </p>
      )}
      {shown.map((section, index) => (
        // An id from the heading's place: a heading's words hold spaces, which an id may not.
        <section key={section.heading} aria-labelledby={`keys-${index}`}>
          <h3 id={`keys-${index}`} className="pb-1 text-xs font-medium text-muted-foreground">
            {section.heading}
          </h3>
          <ul className="flex flex-col divide-y">
            {section.lines.map((line) => (
              <li key={line.label} className="flex items-center gap-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1">{line.label}</span>
                {line.keys.map((key, index) => (
                  <span key={keyParts(key).join(" ")} className="flex items-center gap-1.5">
                    {index > 0 && <span className="text-xs text-muted-foreground">or</span>}
                    <KeyHint bound={key} />
                    <span className="sr-only">{key.aria ?? keyParts(key).join(" then ")}</span>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
