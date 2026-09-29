import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@ofrecord/ui/components/breadcrumb";
import { SidebarTrigger } from "@ofrecord/ui/components/sidebar";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { PaletteButton } from "./command-palette";

/**
 * The sidebar's trigger and where the page sits, from its Project down; each crumb above the page
 * is rendered by its `link`, and `children` follow; the page's `actions` end the row, then the
 * command palette's control. On a phone the Project, which the sidebar names, is left out of a
 * longer trail.
 */
export function PageHeader({
  crumbs,
  children,
  actions,
}: {
  crumbs: { label: string; link?: ReactElement }[];
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      <SidebarTrigger aria-label="Toggle sidebar" className="max-md:size-11" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((crumb, index) => (
            <Fragment key={crumb.label}>
              {index > 0 && <BreadcrumbSeparator className={index === 1 ? "max-md:hidden" : ""} />}
              <BreadcrumbItem
                className={index === 0 && crumbs.length > 1 ? "min-w-0 max-md:hidden" : "min-w-0"}
              >
                {index === crumbs.length - 1 ? (
                  <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                ) : crumb.link ? (
                  <BreadcrumbLink render={crumb.link} className="truncate max-md:py-3">
                    {crumb.label}
                  </BreadcrumbLink>
                ) : (
                  <span className="truncate">{crumb.label}</span>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {children}
      <div className="ml-auto flex items-center gap-2">
        {actions}
        <PaletteButton />
      </div>
    </header>
  );
}
