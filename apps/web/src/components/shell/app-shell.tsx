import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
  SidebarProvider,
  useSidebar,
} from "@ofrecord/ui/components/sidebar";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import {
  ChevronsUpDownIcon,
  CloudOffIcon,
  FileTextIcon,
  InboxIcon,
  ListChecksIcon,
  ListIcon,
  type LucideIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { SignInAgain } from "@/components/error-message";
import { Toaster } from "@/components/toaster";
import { firstView } from "@/lib/case-list";
import { clearAllDrafts } from "@/lib/drafts";
import { focusShown } from "@/lib/focus";
import { type Session, seesSettings, useSessionEnded } from "@/lib/session";
import { objectList, type Project } from "@/lib/tables";
import { CommandPalette } from "./command-palette";
import { FavouriteViews } from "./favourite-views";
import { GlobalKeys } from "./shortcut-help";

/**
 * How current the screen is: live, reconnecting, offline (the browser says so), unreachable (the
 * browser is online but the server does not answer), or shown after the session ended.
 */
export type Connection = "live" | "reconnecting" | "offline" | "unreachable" | "signed-out";

/**
 * The signed-in frame: the Organization, the Project and its screens, who is signed in, and
 * whether what is shown is live, with the command palette over it and the toasts at its corner
 * (`Toaster`). On a phone the sidebar is a sheet the page header opens. From 768 px the frame is
 * the screen's height and each page scrolls within it, and the sidebar folds away while a document
 * is open (`file` in the page's search) unless the reader opens it beside the documents.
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
  /** The Project the page belongs to, or the first when it belongs to none. */
  project: Project | undefined;
  /** How many inbox groups are unread, once read. */
  unread?: number | undefined;
  /** How many changes wait for a connection to be sent. */
  waiting?: number;
  connection: Connection;
  children: ReactNode;
}) {
  const file = useSearch({ strict: false, select: (search: { file?: string }) => search.file });
  const [open, setOpen] = useState(true);
  // Opened beside a document, it stays open as the reader moves between documents, and folds away
  // again with the next document opened after the last one closes.
  const [openBeside, setOpenBeside] = useState(false);
  if (!file && openBeside) setOpenBeside(false);
  return (
    <SidebarProvider
      className="md:h-svh"
      // 224 px, as Linear's sidebar is about 222, so the list and its pane have the room.
      style={{ "--sidebar-width": "14rem" } as CSSProperties}
      open={file ? openBeside : open}
      onOpenChange={(next) => (file ? setOpenBeside(next) : setOpen(next))}
    >
      <CommandPalette projects={projects} project={project}>
        <GlobalKeys project={project} />
        {/* Outside the sidebar, so a press that closes the phone's sheet still has its form; a
            sign-out from here or the palette clears the editor's drafts. */}
        <form
          id="sign-out"
          method="post"
          action="/auth/sign-out"
          onSubmit={clearAllDrafts}
          hidden
        />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-3 focus:ring-ring/50"
        >
          Skip to main content
        </a>
        <Sidebar variant="inset">
          <SidebarHeader>
            <header className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate px-2 pt-1 text-sm font-medium">
                {session.organization.name}
              </p>
              <ConnectionPill connection={connection} waiting={waiting} where="sidebar" />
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
              {project && <ProjectNav projects={projects} project={project} />}
              {seesSettings(session) && (
                <SidebarGroup>
                  <SidebarMenu>
                    <NavItem to="/settings" label="Settings" icon={SettingsIcon} />
                  </SidebarMenu>
                </SidebarGroup>
              )}
            </nav>
          </SidebarContent>
          <SidebarFooter>
            <UserMenu session={session} offline={notConnected(connection)} />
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
        </SidebarInset>
        <Toaster />
      </CommandPalette>
    </SidebarProvider>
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

/** One place in the main navigation, in a menu of its group, marked while the page shown is under it; a process's is under Settings. */
function NavItem({
  to,
  label,
  icon: Icon,
  children,
}: {
  to: "/inbox" | "/work" | "/settings";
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
        isActive={
          !!matchRoute({ to, fuzzy: true }) ||
          (to === "/settings" &&
            (
              [
                "/projects/$projectSlug/processes/$processSlug",
                "/projects/$projectSlug/forms/$formSlug",
                "/projects/$projectSlug/policies/$policySlug",
              ] as const
            ).some((page) => !!matchRoute({ to: page, fuzzy: true })))
        }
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
 * The Project's places: its cases, then the records of each of its objects and the
 * organization's, by plural name, once they are read.
 */
function ProjectNav({ projects, project }: { projects: Project[]; project: Project }) {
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
  return (
    <SidebarGroup>
      {projects.length > 1 ? (
        <ProjectSwitcher projects={projects} project={project} />
      ) : (
        <SidebarGroupLabel>{project.name}</SidebarGroupLabel>
      )}
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            render={<Link to="/projects/$projectSlug/cases" params={params} search={firstView} />}
            isActive={!!matchRoute({ to: "/projects/$projectSlug/cases", params, fuzzy: true })}
            onClick={() => setOpenMobile(false)}
            className="max-md:h-11"
          >
            <ListIcon aria-hidden />
            Cases
          </SidebarMenuButton>
        </SidebarMenuItem>
        {objects?.map((o) => {
          const to = "/projects/$projectSlug/objects/$objectSlug";
          const at = { ...params, objectSlug: o.slug };
          return (
            <SidebarMenuItem key={o.id}>
              <SidebarMenuButton
                render={<Link to={to} params={at} />}
                isActive={!!matchRoute({ to, params: at, fuzzy: true })}
                onClick={() => setOpenMobile(false)}
                className="max-md:h-11"
              >
                <FileTextIcon aria-hidden />
                {o.plural_name}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function ProjectSwitcher({ projects, project }: { projects: Project[]; project: Project }) {
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuButton className="mb-1 font-medium max-md:h-11" />}>
        <span className="truncate">{project.name}</span>
        <ChevronsUpDownIcon className="ml-auto text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-56">
        <DropdownMenuRadioGroup
          value={project.slug}
          onValueChange={(slug: string) => {
            setOpenMobile(false);
            // The open menu goes with the sheet, which would drop focus to the page's body.
            void navigate({
              to: "/projects/$projectSlug/cases",
              params: { projectSlug: slug },
              search: firstView,
            }).then(() => focusShown(null));
          }}
        >
          <DropdownMenuLabel>Projects</DropdownMenuLabel>
          {projects.map((p) => (
            <DropdownMenuRadioItem key={p.id} value={p.slug}>
              {p.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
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

/** Who is signed in, and signing out, which needs a connection: offline it would clear the drafts and fail. */
function UserMenu({ session, offline }: { session: Session; offline: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuButton className="h-auto py-1.5 max-md:min-h-11" />}>
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{session.actor.display_name}</span>
          {session.member && (
            <span className="truncate text-xs text-muted-foreground">{session.member.email}</span>
          )}
        </span>
        <ChevronsUpDownIcon className="ml-auto text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="min-w-56">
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
