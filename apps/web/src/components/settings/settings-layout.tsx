import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { PageHeader } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { useOnline } from "@/lib/online";

const OFFLINE = "settings-offline";

/** What a settings write's control is described by while offline: the layout's one line saying why. */
export const useOfflineReason = () => (useOnline() ? undefined : OFFLINE);

/** The settings' sections, each a page of its own under the area's navigation. */
const sections = [
  { to: "/settings/members", label: "Members" },
  { to: "/settings/projects", label: "Projects" },
] as const;

/**
 * A settings section, as a workspace's settings are in Linear: its header and actions, then the
 * sections beside the page from 768 px, or a row of tabs above it on a phone, and the page. A
 * page within the section, such as one project's, is the last crumb and names itself in its `h1`.
 * Offline, a line above the page says why its writes are disabled.
 */
export function SettingsLayout({
  section,
  page,
  actions,
  children,
}: {
  section: (typeof sections)[number]["label"];
  page?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { to } = sections.find((s) => s.label === section) as (typeof sections)[number];
  const offline = useOfflineReason();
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
          className="flex gap-4 border-b px-4 md:w-48 md:shrink-0 md:flex-col md:gap-0.5 md:border-r md:border-b-0 md:p-2"
        >
          {sections.map((s) => (
            <Link
              key={s.to}
              to={s.to}
              className={cn(
                tabLink,
                "md:h-8 md:rounded-md md:border-b-0 md:px-2 md:aria-[current=page]:bg-muted",
              )}
            >
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col md:overflow-y-auto">
          <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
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
