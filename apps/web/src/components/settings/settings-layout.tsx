import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { Link, Outlet, useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { useOpenAtHash } from "@/hooks/use-open-at-hash";
import { type Action, bind, useActions } from "@/lib/actions";
import { useOnline } from "@/lib/online";
import { seesSettings, useSession } from "@/lib/session";
import {
  ALL_SECTIONS,
  actionOf,
  audienceOf,
  SETTINGS_SECTIONS,
  type SettingsSection,
  sectionsFor,
} from "@/lib/settings-sections";

const OFFLINE = "settings-offline";

/** What a settings write's control is described by while offline: the layout's one line saying why. */
export const useOfflineReason = () => (useOnline() ? undefined : OFFLINE);

/**
 * Whether a section's form is open: when the address asks (`key`, as the palette's page actions
 * and the Organization's menu do) and the reader `may`; the address then forgets it, so a reload
 * does not reopen it. The form opens once the address has forgotten it: its dialog pushes its own
 * history entry as it opens (`useBackCloses`), and a replace after that push would take the
 * entry's mark off, so Cancel left the entry behind and the next Back went to the address that
 * asks again. The third value is whether the address asked, from the first render, for a form
 * whose fields start from it (Set yourself away).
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
  const [open, setOpen] = useState(initially);
  const [wasAsked, setWasAsked] = useState(asked && may);
  if (asked && may && !wasAsked) setWasAsked(true);
  // Opened once the replace has committed, whatever else the address does meanwhile (review N5).
  const opens = useRef(may);
  opens.current = may;
  useEffect(() => {
    if (!asked) return;
    void navigate({
      to: ".",
      search: (was: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(was).filter(([k]) => k !== key)),
      replace: true,
    } as Parameters<typeof navigate>[0]).then(() => {
      if (opens.current) setOpen(true);
    });
  }, [asked, key, navigate]);
  return [open, setOpen, wasAsked] as const;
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
 * sees any. A section the reader does not see says who it is for and leads to the first they do
 * (wave 7, SET-X3), as Linear's settings keep the rest open; a reader who sees none is told so,
 * with the way back to My work.
 */
export function SettingsArea() {
  const session = useSession();
  const matchRoute = useMatchRoute();
  const at = ALL_SECTIONS.find((s) => matchRoute({ to: SETTINGS_SECTIONS[s].path, fuzzy: true }));
  if (at ? SETTINGS_SECTIONS[at].sees(session) : seesSettings(session)) return <Outlet />;
  const first = sectionsFor(session)[0];
  return (
    <>
      <PageHeader crumbs={[{ label: "Settings" }, ...(at ? [{ label: at }] : [])]} />
      <div className="flex flex-1 p-6">
        <NotHere
          title={at ? `${at} is for ${audienceOf(at)}` : "Settings are for members"}
          description={first ? "Your own settings are still yours to change." : undefined}
          action={
            first ? (
              <Link
                to={SETTINGS_SECTIONS[first].path}
                className={buttonVariants({ variant: "outline", touch: true })}
              >
                Go to {first}
              </Link>
            ) : (
              <Link to="/work" className={buttonVariants({ variant: "outline", touch: true })}>
                Back to my work
              </Link>
            )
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

/**
 * A settings section, as Linear's settings are: its navigation is in the sidebar's place
 * (`SettingsNav`), and the page is one centred column, the same width on every section, under the
 * section's visible title and its one line from the map, with its actions at the title's end; each
 * row's action at the column's end. A page within the section, such as one project's, is the last
 * crumb and names itself in its own `h1`. Offline, a line above the page says why its writes are
 * disabled.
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
  useOpenAtHash();
  return (
    <>
      <PageHeader
        title={page ?? section}
        crumbs={[
          { label: "Settings", link: <Link to="/settings" /> },
          page === undefined ? { label: section } : { label: section, link: <Link to={to} /> },
          ...(page === undefined ? [] : [{ label: page }]),
        ]}
      />
      <div className="flex min-w-0 flex-1 flex-col md:overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-8 md:py-10">
          {page === undefined && (
            <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-6">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <h1 className="text-2xl font-semibold tracking-tight">{section}</h1>
                <p className="text-sm text-pretty text-muted-foreground">
                  {SETTINGS_SECTIONS[section].description}
                </p>
              </div>
              {actions && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
              )}
            </div>
          )}
          {offline && (
            <p id={offline} className="text-sm text-muted-foreground">
              {OFFLINE_REASON}
            </p>
          )}
          {children}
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
