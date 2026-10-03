import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/shell/page-header";

/** The settings' sections, each a page of its own under the area's navigation. */
const sections = [{ to: "/settings/members", label: "Members" }] as const;

/**
 * A settings section, as a workspace's settings are in Linear: its header and actions, then the
 * sections beside the page from 768 px, or a row of tabs above it on a phone, and the page.
 */
export function SettingsLayout({
  section,
  actions,
  children,
}: {
  section: (typeof sections)[number]["label"];
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader crumbs={[{ label: "Settings" }, { label: section }]} actions={actions} />
      <div className="flex flex-col md:min-h-0 md:flex-1 md:flex-row">
        <nav
          aria-label="Settings"
          className="flex gap-4 border-b px-4 md:w-48 md:shrink-0 md:flex-col md:gap-0.5 md:border-r md:border-b-0 md:p-2"
        >
          {sections.map((s) => (
            <Link
              key={s.to}
              to={s.to}
              className="flex h-11 items-center border-b-2 border-transparent text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-[current=page]:border-foreground aria-[current=page]:text-foreground md:h-8 md:rounded-md md:border-b-0 md:px-2 md:aria-[current=page]:bg-muted"
            >
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col md:overflow-y-auto">
          <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
            <h1 className="sr-only">{section}</h1>
            {children}
          </div>
        </div>
      </div>
    </>
  );
}
