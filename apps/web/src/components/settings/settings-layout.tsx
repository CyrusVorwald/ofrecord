import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { type Action, bind, useActions } from "@/lib/actions";
import { useNativeMeetings } from "@/lib/meetings";
import { useOnline } from "@/lib/online";
import { isMember, seesSettings, useSession } from "@/lib/session";
import {
  ALL_SECTIONS,
  actionOf,
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionsFor,
} from "@/lib/settings-sections";
import { webhookList } from "@/lib/tables";
import { isFailing } from "@/lib/webhook-health";

const OFFLINE = "settings-offline";
const groupHeading = "hidden px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground md:block";

/** What a settings write's control is described by while offline: the layout's one line saying why. */
export const useOfflineReason = () => (useOnline() ? undefined : OFFLINE);

/**
 * Whether a section's form is open: at first when the address asks (`key`, as the palette's page
 * actions and the Organization's menu do) and the reader `may`; the address then forgets it, so a
 * reload does not reopen it.
 */
export function useAskedToOpen(
  may: boolean,
  key: "open" | "invite" | "away" = "open",
  initially = false,
) {
  const navigate = useNavigate();
  const asked = useSearch({
    strict: false,
    select: (search: Record<string, unknown>) => search[key] === true,
  });
  const [open, setOpen] = useState(initially || (asked && may));
  if (asked && !open && may) setOpen(true);
  useEffect(() => {
    if (!asked) return;
    void navigate({
      to: ".",
      search: (was: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(was).filter(([k]) => k !== key)),
      replace: true,
    } as Parameters<typeof navigate>[0]);
  }, [asked, key, navigate]);
  return [open, setOpen] as const;
}

/** C does a section's page action, as Linear's C creates where the reader is. */
export const SECTION_ACTION_KEY = bind("c");

/**
 * Registers a section's page action while its page shows (wave 7, SET-X1), so the palette lists it
 * under Settings and "?" with the page's keys, C: `run` opens its form, as the header's button does.
 */
export function useSectionAction(section: SettingsSection, may: boolean, run: () => void) {
  const action = actionOf(section);
  const run_ = useRef(run);
  run_.current = run;
  useActions(
    useMemo<Action[]>(
      () =>
        action && may
          ? [
              {
                id: `settings-action:${section}`,
                label: action.label,
                group: "Settings",
                keywords: [...action.keywords],
                key: SECTION_ACTION_KEY,
                scope: "page",
                kind: "focus",
                opens: true,
                run: () => run_.current(),
              },
            ]
          : [],
      [action, may, section],
    ),
  );
}

/**
 * The settings area: the section the address names to whoever sees it, and `/settings` to whoever
 * sees any; anyone else is told so, with the way back to My work.
 */
export function SettingsArea() {
  const session = useSession();
  const matchRoute = useMatchRoute();
  const at = ALL_SECTIONS.find((s) => matchRoute({ to: SETTINGS_SECTIONS[s].path, fuzzy: true }));
  return (at ? SETTINGS_SECTIONS[at].sees(session) : seesSettings(session)) ? (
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
export function SettingsLoading({ section }: { section: SettingsSection }) {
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
    // The section shown's own link, found by its address in code: a selector string would read
    // as a class to the token check.
    const current = Array.from(nav?.querySelectorAll<HTMLElement>("a") ?? []).find(
      (a) => a.getAttribute("href") === path,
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
  section: SettingsSection;
  page?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const to = SETTINGS_SECTIONS[section].path;
  const offline = useOfflineReason();
  const session = useSession();
  const shown = sectionsFor(session, useNativeMeetings());
  const strip = useCurrentInView(to);
  // How many of the reader's webhooks are failing, beside Webhooks (wave 7, SA-7).
  const failing = (
    useQuery({ ...webhookList, enabled: isMember(session) }).data?.items ?? []
  ).filter(isFailing).length;
  return (
    <>
      <PageHeader
        title={page ?? section}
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
              {"account" in SETTINGS_SECTIONS[label] &&
                !shown
                  .slice(0, shown.indexOf(label))
                  .some((s) => "account" in SETTINGS_SECTIONS[s]) && (
                  <p className={groupHeading}>Your account</p>
                )}
              <Link
                to={SETTINGS_SECTIONS[label].path}
                className={cn(
                  tabLink,
                  "shrink-0 gap-2 whitespace-nowrap md:h-8 md:rounded-md md:border-b-0 md:px-2 md:aria-[current=page]:bg-muted",
                )}
              >
                {label}
                {label === "Webhooks" && failing > 0 && (
                  <span className="text-xs text-muted-foreground tabular-nums md:ml-auto">
                    <span aria-hidden>{failing}</span>
                    <span className="sr-only">{failing} failing</span>
                  </span>
                )}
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
