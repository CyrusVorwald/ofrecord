import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  useSidebar,
} from "@ofrecord/ui/components/sidebar";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useMatchRoute,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  CircleHelpIcon,
  CloudOffIcon,
  FileTextIcon,
  InboxIcon,
  ListChecksIcon,
  ListIcon,
  type LucideIcon,
  SearchIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { SignInAgain } from "@/components/error-message";
import { KeyHint } from "@/components/key-hint";
import { KeyTip } from "@/components/key-tip";
import { SettingsNav } from "@/components/shell/settings-nav";
import { Toaster } from "@/components/toaster";
import { useTabBar } from "@/hooks/use-tab-bar";
import { GO_KEYS, NEW_CASE_KEY } from "@/lib/actions";
import { firstView } from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { newCaseOver, newCasePage, useNewCaseOffProject } from "@/lib/new-case";
import { forgetShell, recall, remember } from "@/lib/remembered";
import { mayGrant, mayStartCase, type Session, seesSettings, useSessionEnded } from "@/lib/session";
import { objectList, type Project } from "@/lib/tables";
import { forgetTheme } from "@/lib/theme";
import { ROUTE_ANNOUNCER } from "@/lib/title";
import { workCount } from "@/lib/work-count";
import { AwayItems, useAway } from "./away-status";

/** The away dialog's code, loaded only once someone opens it, so no page's first load carries it. */
const loadAway = () => import("./away-dialog");
const AwayDialog = lazy(() => loadAway().then((m) => ({ default: m.AwayDialog })));

/** The user menu's control, which the away dialog hands focus back to. */
const USER_MENU = "user-menu";

import { Dialog, DialogContent, DialogTitle } from "@ofrecord/ui/components/dialog";
import { Pending } from "@/components/error-message";
import { CommandPalette, openPalette, PALETTE_KEY } from "./command-palette";
import { FavouriteViews } from "./favourite-views";
import { GlobalKeys, HELP_KEY, openShortcutHelp } from "./shortcut-help";

/**
 * Whether Settings is shown, whose navigation then takes the sidebar's place (wave 7, SA-13), and
 * the page the reader was on before it, where Back to app returns: home when they came straight in.
 */
function useSettingsPlace() {
  const href = useRouterState({ select: (state) => state.location.href });
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const inSettings = pathname === "/settings" || pathname.startsWith("/settings/");
  const [back, setBack] = useState("/");
  if (!inSettings && back !== href) setBack(href);
  return { inSettings, back };
}

/**
 * How current the screen is: live, reconnecting, offline (the browser says so), unreachable (the
 * browser is online but the server does not answer), or shown after the session ended.
 */
export type Connection = "live" | "reconnecting" | "offline" | "unreachable" | "signed-out";

/**
 * The signed-in frame: the Organization, the Project and its screens, who is signed in, and
 * whether what is shown is live, with the command palette over it and the toasts at its corner
 * (`Toaster`). On a phone the sidebar is a sheet the page header opens. From 768 px the frame is
 * the screen's height and each page scrolls within it; the sidebar folds only when the reader folds
 * it, a document open or not.
 */
export function AppShell({
  session,
  projects,
  project,
  unread,
  waiting = 0,
  connection,
  children,
}: {
  session: Session;
  projects: Project[];
  /** The Project the page belongs to, else the one last shown, else the first (`shownProject`). */
  project: Project | undefined;
  /** How many inbox groups are unread, once read. */
  unread?: number | undefined;
  /** How many changes wait for a connection to be sent. */
  waiting?: number;
  connection: Connection;
  children: ReactNode;
}) {
  // Folded or not as the reader last left it, read before the first paint (`_app` renders here),
  // and changed by the reader alone: opening a document leaves it as it is (ST-6, as Linear's).
  const [open, setOpen] = useState(() => recall(session, "folded") !== true);
  const { inSettings, back } = useSettingsPlace();
  // The away dialog, held here, outside the phone's sheet the user menu sits in (D-10, D-16); its
  // code loads once it is first asked for, then stays, so it closes as any dialog does.
  const [away, setAway] = useState<boolean>();
  return (
    <SidebarProvider
      className="md:h-svh"
      // 224 px, as Linear's sidebar is about 222, so the list and its pane have the room.
      style={{ "--sidebar-width": "14rem" } as CSSProperties}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        remember(session, "folded", !next);
      }}
    >
      <CommandPalette projects={projects} project={project}>
        <GlobalKeys project={project} projects={projects} session={session} />
        {/* Outside the sidebar, so a press that closes the phone's sheet still has its form; a
            sign-out from here or the palette clears the editor's drafts. */}
        <form
          id="sign-out"
          method="post"
          action="/auth/sign-out"
          onSubmit={() => {
            forgetShell();
            forgetTheme();
          }}
          hidden
        />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-3 focus:ring-ring/50"
        >
          Skip to main content
        </a>
        <CloseSheetOnNavigation />
        <Sidebar variant="inset">
          {inSettings ? (
            <SidebarContent>
              <SettingsNav back={back} />
            </SidebarContent>
          ) : (
            <AppNav
              session={session}
              projects={projects}
              project={project}
              connection={connection}
              waiting={waiting}
              unread={unread}
            />
          )}
          <SidebarFooter className="flex-row items-center gap-1">
            <UserMenu
              session={session}
              offline={notConnected(connection)}
              onAway={() => setAway(true)}
            />
            <KeyTip label="Keyboard shortcuts" bound={HELP_KEY}>
              <Button
                variant="ghost"
                size="icon-sm"
                touch
                aria-label="Keyboard shortcuts"
                onClick={openShortcutHelp}
                className="text-muted-foreground"
              >
                <CircleHelpIcon aria-hidden />
              </Button>
            </KeyTip>
          </SidebarFooter>
        </Sidebar>
        <SidebarInset
          id="main"
          tabIndex={-1}
          className="outline-none md:min-h-0 md:overflow-hidden md:border"
        >
          <SessionNotice />
          <ConnectionStatus connection={connection} waiting={waiting} />
          <ConnectionPill connection={connection} waiting={waiting} where="phone" />
          {children}
          <TabBar unread={unread} />
        </SidebarInset>
        {/* Which page a navigation arrived at, said once (`announceArrival`), as Linear's announcer. */}
        <p id={ROUTE_ANNOUNCER} aria-live="polite" aria-atomic="true" className="sr-only" />
        {away !== undefined && (
          // A first press on a slow connection still opens the dialog's frame (review R2-N7).
          <Suspense fallback={<AwayLoading open={away} onOpenChange={setAway} />}>
            <AwayDialog
              open={away}
              onOpenChange={setAway}
              finalFocus={() => document.getElementById(USER_MENU)}
            />
          </Suspense>
        )}
        <Toaster />
      </CommandPalette>
    </SidebarProvider>
  );
}

/** The app's own navigation in the sidebar: the Organization, search, New case, then the places. */
function AppNav({
  session,
  projects,
  project,
  unread,
  waiting,
  connection,
}: {
  session: Session;
  projects: Project[];
  project: Project | undefined;
  unread: number | undefined;
  waiting: number;
  connection: Connection;
}) {
  return (
    <>
      <SidebarHeader>
        <header className="flex items-center gap-1">
          <OrganizationMenu session={session} />
          <ConnectionPill connection={connection} waiting={waiting} where="sidebar" />
          <KeyTip label="Search or go to" bound={PALETTE_KEY}>
            <Button
              variant="ghost"
              size="icon-sm"
              touch
              aria-label="Search or go to"
              onClick={openPalette}
              className="ml-auto"
            >
              <SearchIcon aria-hidden />
            </Button>
          </KeyTip>
          <NewCase session={session} project={project} projects={projects} />
          <CloseSheet />
        </header>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main">
          <SidebarGroup>
            <SidebarMenu>
              <Inbox unread={unread} />
              <NavItem to="/work" label="My work" icon={ListChecksIcon} />
            </SidebarMenu>
          </SidebarGroup>
          <FavouriteViews projectCount={projects.length} />
          {projects.length > 0 && (
            <ProjectGroups session={session} projects={projects} shown={project} />
          )}
        </nav>
      </SidebarContent>
    </>
  );
}

function CloseSheet() {
  const { isMobile, setOpenMobile } = useSidebar();
  if (!isMobile) return null;
  return (
    <Button
      variant="ghost"
      size="icon"
      touch
      aria-label="Close"
      onClick={() => setOpenMobile(false)}
    >
      <XIcon aria-hidden />
    </Button>
  );
}

/** The Inbox, with how many of its groups are unread in the accent, as Linear's badge; quiet at none. */
function Inbox({ unread }: { unread: number | undefined }) {
  return (
    <NavItem to="/inbox" label="Inbox" icon={InboxIcon}>
      {unread !== undefined && unread > 0 && (
        <SidebarMenuBadge className="text-brand max-md:top-3!">
          {unread}
          <span className="sr-only"> unread</span>
        </SidebarMenuBadge>
      )}
    </NavItem>
  );
}

/** One place in the main navigation, in a menu of its group, marked while the page shown is under it. */
function NavItem({
  to,
  label,
  icon: Icon,
  children,
}: {
  to: "/inbox" | "/work";
  label: string;
  icon: LucideIcon;
  children?: ReactNode;
}) {
  const matchRoute = useMatchRoute();
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={<Link to={to} />}
        isActive={!!matchRoute({ to, fuzzy: true })}
        onClick={() => setOpenMobile(false)}
        className="max-md:h-11"
      >
        <Icon aria-hidden />
        {label}
      </SidebarMenuButton>
      {children}
    </SidebarMenuItem>
  );
}

/**
 * The Organization's menu, as Linear's workspace menu: Settings (G then S), Invite people, and
 * Keyboard shortcuts (?), each where the reader may.
 */
function OrganizationMenu({ session }: { session: Session }) {
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  const go = (to: "/settings" | "/settings/members", search?: { invite: true }) => {
    setOpenMobile(false);
    // The open menu goes with the sheet, which would drop focus to the page's body.
    void navigate({ to, ...(search ? { search } : {}) }).then(() => {
      if (document.activeElement === document.body) focusShown(null);
    });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<SidebarMenuButton className="w-auto min-w-0 shrink font-medium max-md:h-11" />}
      >
        <span className="truncate">{session.organization.name}</span>
        <ChevronDownIcon className="text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {seesSettings(session) && (
          <DropdownMenuItem onClick={() => go("/settings")}>
            Settings
            <KeyHint bound={GO_KEYS.settings} className="ml-auto" />
          </DropdownMenuItem>
        )}
        {mayGrant(session) && (
          <DropdownMenuItem onClick={() => go("/settings/members", { invite: true })}>
            Invite people
          </DropdownMenuItem>
        )}
        {(seesSettings(session) || mayGrant(session)) && <DropdownMenuSeparator />}
        <DropdownMenuItem onClick={openShortcutHelp}>
          Keyboard shortcuts
          <KeyHint bound={HELP_KEY} className="ml-auto" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * New case: on a Project's page, in that Project, as Linear's New issue starts in the team shown;
 * elsewhere across the Projects (CMP-8). Shown to a reader who may start cases somewhere.
 */
function NewCase({
  session,
  project,
  projects,
}: {
  session: Session;
  project: Project | undefined;
  projects: Project[];
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const offProject = useNewCaseOffProject(session, projects);
  const navigate = useNavigate();
  const onProject = !!useMatchRoute()({ to: "/projects/$projectSlug", fuzzy: true });
  const here = onProject && project && mayStartCase(session, project) ? project : undefined;
  if (!here && !projects.some((p) => mayStartCase(session, p))) return null;
  const label = here ? `New case in ${here.name}` : "New case";
  return (
    <KeyTip label={label} bound={NEW_CASE_KEY}>
      <Link
        // A phone opens New case as its page, never the dialog first (CT-7).
        {...(here
          ? isMobile
            ? newCasePage(here.slug)
            : newCaseOver(here.slug)
          : { to: "/new" as const })}
        aria-label={label}
        onClick={(event) => {
          setOpenMobile(false);
          // Off a Project, over this page on the one process or the last one (S2); a new tab
          // or window keeps the link's own address.
          if (here || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          void offProject().then((to) => navigate(to as Parameters<typeof navigate>[0]));
        }}
        className={buttonVariants({ variant: "outline", size: "icon-sm", touch: true })}
      >
        <SquarePenIcon aria-hidden />
      </Link>
    </KeyTip>
  );
}

/**
 * Every open Project, as Linear lists the reader's teams: each a group that folds, its cases
 * then the records of each of its objects by plural name. Each group stays as the reader left it,
 * in this browser; one never opened or folded is open while it is the Project shown.
 */
function ProjectGroups({
  session,
  projects,
  shown,
}: {
  session: Session;
  projects: Project[];
  shown: Project | undefined;
}) {
  const [groups, setGroups] = useState(() => recall(session, "groups") ?? {});
  const toggle = (id: string, open: boolean) => {
    const next = { ...groups, [id]: open };
    setGroups(next);
    remember(session, "groups", next);
  };
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Projects</SidebarGroupLabel>
      <SidebarMenu aria-label="Projects">
        {projects.map((p) => (
          <ProjectGroup
            key={p.id}
            project={p}
            open={groups[p.id] ?? p.id === shown?.id}
            onOpenChange={(open) => toggle(p.id, open)}
          />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function ProjectGroup({
  project,
  open,
  onOpenChange,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} render={<SidebarMenuItem />}>
      <CollapsibleTrigger render={<SidebarMenuButton className="group/project max-md:h-11" />}>
        <span className="truncate">{project.name}</span>
        <ChevronRightIcon
          aria-hidden
          className="text-muted-foreground transition-transform group-data-[panel-open]/project:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ProjectPlaces project={project} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A Project's places, read once its group is open: its cases, then each object's records. */
function ProjectPlaces({ project }: { project: Project }) {
  const matchRoute = useMatchRoute();
  const { setOpenMobile } = useSidebar();
  const params = { projectSlug: project.slug };
  const objects = useQuery({
    ...objectList(project.id),
    select: (page) =>
      page.items
        .filter((o) => !o.archived_at)
        .sort((a, b) => a.plural_name.localeCompare(b.plural_name)),
  }).data;
  const place = "max-md:h-11 md:h-8";
  return (
    <SidebarMenuSub className="mx-0 border-l-0 px-0 pl-3">
      <SidebarMenuSubItem>
        <SidebarMenuSubButton
          render={<Link to="/projects/$projectSlug/cases" params={params} search={firstView} />}
          isActive={!!matchRoute({ to: "/projects/$projectSlug/cases", params, fuzzy: true })}
          onClick={() => setOpenMobile(false)}
          className={place}
        >
          <ListIcon aria-hidden />
          <span>Cases</span>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
      {objects?.map((o) => {
        const to = "/projects/$projectSlug/objects/$objectSlug";
        const at = { ...params, objectSlug: o.slug };
        return (
          <SidebarMenuSubItem key={o.id}>
            <SidebarMenuSubButton
              render={<Link to={to} params={at} />}
              isActive={!!matchRoute({ to, params: at, fuzzy: true })}
              onClick={() => setOpenMobile(false)}
              className={place}
            >
              <FileTextIcon aria-hidden />
              <span>{o.plural_name}</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        );
      })}
    </SidebarMenuSub>
  );
}

/**
 * That the session ended, with a sign-in in a new tab: at the top of the main region, and where a
 * document covers the page on a phone, in its message row too.
 */
export function SessionNotice({ className }: { className?: string }) {
  const ended = useSessionEnded();
  return (
    <p role="status" className={cn("border-b px-4 py-2 text-sm empty:sr-only", className)}>
      {ended && (
        <>
          Your session ended. <SignInAgain />.
        </>
      )}
    </p>
  );
}

/**
 * The phone's tab bar (wave 7, D-9), as Linear Mobile's and GitHub's: the Inbox with how many are
 * unread, My work with how many wait (D-11: on a phone neither the sidebar nor My work's header is in
 * view, so the bar says both; from 768 px the sidebar keeps the Inbox's count alone, as Linear's),
 * and Search, held at the foot of the screen in the page's flow
 * on the places a person goes to and from (`useTabBar`), so it covers nothing at the page's end. It
 * steps aside while rows are selected, and on a touch screen while a text field has focus, when the
 * on-screen keyboard is up. The sidebar's sheet stays the whole navigation.
 */
function TabBar({ unread }: { unread: number | undefined }) {
  const shown = useTabBar();
  const asks = useQuery({ ...workCount(), enabled: shown }).data;
  const matchRoute = useMatchRoute();
  if (!shown) return null;
  const tab =
    "relative flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=page]:text-foreground";
  const count = (n: number | undefined, words: string, brand: boolean) =>
    n !== undefined &&
    n > 0 && (
      <span
        className={cn(
          "absolute top-0.5 left-1/2 ml-2.5 min-w-4 rounded-full bg-background px-1 text-center text-xs tabular-nums",
          brand ? "text-brand" : "text-muted-foreground",
        )}
      >
        {n}
        <span className="sr-only"> {words}</span>
      </span>
    );
  return (
    <nav
      aria-label="Places"
      data-tab-bar
      // Hidden while rows are selected, whose bar takes the foot as Linear Mobile's toolbar does,
      // and, on a touch screen, while a text field has focus, when the on-screen keyboard is up.
      className="sticky bottom-0 z-10 flex gap-1 border-t bg-background px-2 pt-1 pb-safe md:hidden [html[data-rows-selected]_&]:hidden pointer-coarse:[body:has(:is(input:not([type=checkbox],[type=radio],[type=button],[type=submit]),textarea,[contenteditable=true]):focus)_&]:hidden"
    >
      <Link
        to="/inbox"
        className={tab}
        aria-current={matchRoute({ to: "/inbox" }) ? "page" : undefined}
      >
        <InboxIcon aria-hidden className="size-5" />
        Inbox
        {count(unread, "unread", true)}
      </Link>
      <Link
        to="/work"
        className={tab}
        aria-current={matchRoute({ to: "/work" }) ? "page" : undefined}
      >
        <ListChecksIcon aria-hidden className="size-5" />
        My work
        {count(asks, "waiting on you", false)}
      </Link>
      {/* Named as the header's control it stands in for, its word "Search" within that name. */}
      <button type="button" aria-label="Search or go to" className={tab} onClick={openPalette}>
        <SearchIcon aria-hidden className="size-5" />
        Search
      </button>
    </nav>
  );
}

/** Whether the server cannot be reached, by the browser's word or by its own silence. */
const notConnected = (connection: Connection) =>
  connection === "offline" || connection === "unreachable";

/**
 * Not connected, what the screen is, and how many changes wait to be sent, as Linear's badge counts
 * them ("Offline 1"): "You are offline. What you see is what was loaded. 1 change will be sent when
 * you reconnect, if this tab stays open." When the browser is online but the server does not answer
 * it says "OfRecord can't be reached." instead. They wait in this tab's memory alone (DECISIONS.md,
 * offline reads), so the sentence says so, and leaving asks first (`useLeaveGuard`).
 */
const connectionSentence = (connection: Connection, waiting: number): string => {
  if (connection === "reconnecting") return "Reconnecting. Changes by others may not show yet.";
  if (!notConnected(connection)) return "";
  return [
    connection === "offline" ? "You are offline." : "OfRecord can't be reached.",
    "What you see is what was loaded.",
    waiting > 0 &&
      `${waiting} ${waiting === 1 ? "change" : "changes"} will be sent when you reconnect, if this tab stays open.`,
  ]
    .filter(Boolean)
    .join(" ");
};

/**
 * Says to assistive technology, once, when the screen is not live, and why, with the changes
 * waiting to be sent; the pill shows it, so nothing on the page moves.
 */
function ConnectionStatus({ connection, waiting }: { connection: Connection; waiting: number }) {
  return (
    <p role="status" className="sr-only">
      {connectionSentence(connection, waiting)}
    </p>
  );
}

/**
 * Linear's offline pill: "Offline", with the changes waiting ("Offline 2"), or "Reconnecting",
 * beside the Organization's name, its sentence on hover or press. On a phone, where the sidebar is
 * a sheet, it floats at the screen's corner, so it is there with the sheet closed; only one shows.
 */
function ConnectionPill({
  connection,
  waiting,
  where,
}: {
  connection: Connection;
  waiting: number;
  where: "sidebar" | "phone";
}) {
  const { isMobile } = useSidebar();
  const sentence = connectionSentence(connection, waiting);
  if (!sentence || isMobile !== (where === "phone")) return null;
  const label = connection === "reconnecting" ? "Reconnecting" : "Offline";
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={
          <button
            type="button"
            aria-label={sentence}
            className={cn(
              "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border bg-background px-2 text-xs text-muted-foreground",
              where === "phone" && "fixed bottom-4 left-4 z-40 h-11 px-3 shadow-sm",
            )}
          />
        }
      >
        <CloudOffIcon className="size-3.5" aria-hidden />
        {label}
        {notConnected(connection) && waiting > 0 && <span>{waiting}</span>}
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="w-64 text-sm">
        {sentence}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The phone's sidebar sheet closes on any navigation, in one place (wave 7, daily walkthrough
 * D-10): a link, a menu item, or a key that leaves the page from inside it never leaves the sheet
 * over the page it opened. It closes as the navigation starts, once for each address, so a sheet
 * the reader opens while the next page still loads stays open: closed once that page resolved, a
 * sheet opened meanwhile went from under the reader's press, and a page reloaded for an event
 * while it loads starts again for the same address.
 */
function CloseSheetOnNavigation() {
  const { setOpenMobile } = useSidebar();
  const router = useRouter();
  useEffect(() => {
    // The address it closed for, until that navigation lands; a later one to it closes again.
    let closedFor: string | undefined;
    const starts = router.subscribe("onBeforeNavigate", ({ hrefChanged, toLocation }) => {
      if (!hrefChanged || toLocation.href === closedFor) return;
      closedFor = toLocation.href;
      setOpenMobile(false);
    });
    const lands = router.subscribe("onResolved", () => {
      closedFor = undefined;
    });
    return () => {
      starts();
      lands();
    };
  }, [router, setOpenMobile]);
  return null;
}

/**
 * The away dialog's frame while its code arrives: its title, and a loading state in place. A plain
 * dialog, not a `FormDialog`, whose history entry would be undone as the real one takes its place
 * (`useBackCloses`, review R2-N7).
 */
function AwayLoading({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>Away</DialogTitle>
        <Pending error={undefined} what="away dialog" />
      </DialogContent>
    </Dialog>
  );
}

/** Who is signed in, and signing out, which needs a connection: offline it would clear the drafts and fail. */
function UserMenu({
  session,
  offline,
  onAway,
}: {
  session: Session;
  offline: boolean;
  onAway: () => void;
}) {
  // Away, the trigger says so where the email was, as Slack's avatar shows a status (wave 7, SA-6).
  const away = useAway(session);
  const { setOpenMobile } = useSidebar();
  return (
    // Away's code is fetched as the menu opens, so its dialog opens at once (review N1).
    <DropdownMenu onOpenChange={(open) => open && void loadAway()}>
      <DropdownMenuTrigger
        id={USER_MENU}
        render={<SidebarMenuButton className="h-auto py-1.5 max-md:min-h-11" />}
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{session.actor.display_name}</span>
          {away ? (
            <span className="truncate text-xs text-muted-foreground">{away.short}</span>
          ) : (
            session.member && (
              <span className="truncate text-xs text-muted-foreground">{session.member.email}</span>
            )
          )}
        </span>
        <ChevronsUpDownIcon className="ml-auto text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="min-w-56">
        <AwayItems
          session={session}
          offline={offline}
          onAway={() => {
            // On a phone the sidebar's sheet steps aside for the dialog (D-10).
            setOpenMobile(false);
            onAway();
          }}
          onBack={() => {
            setOpenMobile(false);
            // The menu's own control leaves with the sheet: focus goes back to what opened the
            // sheet, never to the page's body (review R2-N6).
            setTimeout(() =>
              document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')?.focus(),
            );
          }}
        />
        <DropdownMenuItem
          render={<button type="submit" form="sign-out" />}
          nativeButton
          disabled={offline}
          aria-describedby={offline ? "sign-out-offline" : undefined}
        >
          Sign out
        </DropdownMenuItem>
        {offline && (
          <p id="sign-out-offline" className="px-2 py-1.5 text-xs text-muted-foreground">
            {OFFLINE_REASON}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
