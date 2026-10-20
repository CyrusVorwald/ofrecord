import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, Outlet, useMatchRoute } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useRef } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { useNativeMeetings } from "@/lib/meetings";
import { useOnline } from "@/lib/online";
import {
  administers,
  isMember,
  mayDelegate,
  mayRun,
  type Session,
  seesSettings,
  setsPermissions,
  useSession,
} from "@/lib/session";

const OFFLINE = "settings-offline";
const groupHeading = "hidden px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground md:block";

/** What a settings write's control is described by while offline: the layout's one line saying why. */
export const useOfflineReason = () => (useOnline() ? undefined : OFFLINE);

/**
 * The settings' sections, each a page of its own under the area's navigation: its path, who sees
 * it, and the group it is listed under, the reader's own settings apart from the workspace's. The
 * sections listed, the area's guard, and where `/settings` opens all read this.
 */
const sections = {
  Members: { path: "/settings/members", sees: administers },
  Projects: { path: "/settings/projects", sees: administers },
  Organization: { path: "/settings/organization", sees: administers },
  Apps: { path: "/settings/apps", sees: (s: Session) => mayRun(s, "install-app") },
  Permissions: { path: "/settings/permissions", sees: setsPermissions },
  // Records officers' (wave 6, slice F; ADR 0018, section 8).
  "Legal holds": { path: "/settings/holds", sees: (s: Session) => mayRun(s, "list-legal-holds") },
  Notifications: { path: "/settings/notifications", sees: isMember, account: true },
  // OfRecord's own meetings are paused; the page shows only where a deployment turns them on.
  Calendar: { path: "/settings/calendar", sees: isMember, account: true, native: true },
  Delegations: { path: "/settings/delegations", sees: mayDelegate, account: true },
  // A Member's own; an administrator reads every one there too (ADR 0014).
  Webhooks: { path: "/settings/webhooks", sees: isMember, account: true },
  // The reader's own accounts a case searches and reads as them (wave 6, slice K2).
  "Connected accounts": { path: "/settings/accounts", sees: isMember, account: true },
  "Connected clients": { path: "/settings/connections", sees: isMember, account: true },
} as const;
type Section = keyof typeof sections;

const all = Object.keys(sections) as Section[];
const sectionsFor = (session: Session, native = false) =>
  all.filter((s) => sections[s].sees(session) && (native || !("native" in sections[s])));

/** The first section the reader sees, which `/settings` opens. */
export const firstSection = (session: Session) =>
  sections[sectionsFor(session)[0] ?? "Members"].path;

/**
 * The settings area: the section the address names to whoever sees it, and `/settings` to whoever
 * sees any; anyone else is told so, with the way back to My work.
 */
export function SettingsArea() {
  const session = useSession();
  const matchRoute = useMatchRoute();
  const at = all.find((s) => matchRoute({ to: sections[s].path, fuzzy: true }));
  return (at ? sections[at].sees(session) : seesSettings(session)) ? (
    <Outlet />
  ) : (
    <>
      <PageHeader crumbs={[{ label: "Settings" }]} />
      <div className="flex flex-1 p-6">
        <NotHere
          title="Settings are for administrators"
          action={
            <Link to="/work" className={buttonVariants({ variant: "outline", touch: true })}>
              Back to my work
            </Link>
          }
        />
      </div>
    </>
  );
}

/** A section while it is read: its frame, and the loading bar once the read is slow. */
export function SettingsLoading({ section }: { section: Section }) {
  return (
    <SettingsLayout section={section}>
      <PageLoading />
    </SettingsLayout>
  );
}

/** The tab strip, its current tab scrolled into view within it on a phone, never the page. */
function useCurrentInView(path: string) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = strip.current;
    // Found by its attribute in code: a selector string would read as a class to the token check.
    const current = Array.from(nav?.querySelectorAll<HTMLElement>("a") ?? []).find(
      (a) => a.getAttribute("aria-current") === "page",
    );
    if (!nav || !current || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollTo({ left: current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2 });
  }, [path]);
  return strip;
}

/**
 * A settings section, as a workspace's settings are in Linear: its header and actions, then the
 * sections beside the page from 768 px, or on a phone one row of tabs above it that scrolls within
 * itself, the one shown scrolled into view, as GitHub's and Linear's mobile settings, so the page
 * never scrolls sideways at 390 px; and the page in one centred column, the same width on every section, each row's action
 * at the column's end. A
 * page within the section, such as one project's, is the last crumb and names itself in its `h1`.
 * Offline, a line above the page says why its writes are disabled.
 */
export function SettingsLayout({
  section,
  page,
  actions,
  children,
}: {
  section: Section;
  page?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const to = sections[section].path;
  const offline = useOfflineReason();
  const shown = sectionsFor(useSession(), useNativeMeetings());
  const strip = useCurrentInView(to);
  return (
    <>
      <PageHeader
        crumbs={[
          { label: "Settings" },
          page === undefined ? { label: section } : { label: section, link: <Link to={to} /> },
          ...(page === undefined ? [] : [{ label: page }]),
        ]}
        actions={actions}
      />
      <div className="flex flex-col md:min-h-0 md:flex-1 md:flex-row">
        <nav
          aria-label="Settings"
          ref={strip}
          className="relative flex shrink-0 gap-x-4 overflow-x-auto overscroll-x-contain border-b px-4 md:w-48 md:flex-col md:gap-0.5 md:overflow-visible md:border-r md:border-b-0 md:p-2"
        >
          {shown.map((label) => (
            <Fragment key={label}>
              {/* The reader's own settings, listed last, apart from the workspace's, under one heading. */}
              {"account" in sections[label] &&
                !shown.slice(0, shown.indexOf(label)).some((s) => "account" in sections[s]) && (
                  <p className={groupHeading}>Your account</p>
                )}
              <Link
                to={sections[label].path}
                className={cn(
                  tabLink,
                  "shrink-0 whitespace-nowrap md:h-8 md:rounded-md md:border-b-0 md:px-2 md:aria-[current=page]:bg-muted",
                )}
              >
                {label}
              </Link>
            </Fragment>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col md:overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
            {page === undefined && <h1 className="sr-only">{section}</h1>}
            {offline && (
              <p id={offline} className="text-sm text-muted-foreground">
                {OFFLINE_REASON}
              </p>
            )}
            {children}
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * A settings form opened in place, as Add webhook's and Add rule's are: its fields, the refusal no
 * field shows, then its act and Cancel; Escape cancels.
 */
export function SettingsForm({
  label,
  act,
  pending,
  error,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  act: string;
  pending: boolean;
  error: Error | null;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const offline = useOfflineReason();
  return (
    <form
      noValidate
      aria-label={label}
      className="flex flex-col gap-4 rounded-lg border p-4"
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {children}
      {error && <ErrorMessage error={error} />}
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={pending} aria-describedby={offline}>
          {act}
        </CommandButton>
        <Button variant="ghost" touch onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
