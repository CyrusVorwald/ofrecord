import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@ofrecord/ui/components/breadcrumb";
import { cn } from "@ofrecord/ui/lib/utils";
import { Fragment, type ReactElement, type ReactNode } from "react";

/** One part of a pane's crumb: its words, a link when `link` renders it, and its own classes. */
export interface PaneCrumb {
  label: ReactNode;
  link?: ReactElement;
  className?: string;
}

/**
 * A split view's pane header, as Linear's issue pane has one: held at the top of the pane, 48 px as
 * the list's header, where the row chosen sits on the left in shadcn's breadcrumb, and `children`,
 * its controls, on the right. Shared by the Inbox's pane and My work's.
 */
export function PaneHeader({ crumbs, children }: { crumbs: PaneCrumb[]; children?: ReactNode }) {
  return (
    <div
      data-slot="pane-header"
      className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between gap-3 border-b bg-background px-6 text-sm"
    >
      <Breadcrumb aria-label="Pane" className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((crumb, index) => (
            <Fragment
              // biome-ignore lint/suspicious/noArrayIndexKey: a crumb is its place in the trail, and two may share a name
              key={index}
            >
              {index > 0 && <BreadcrumbSeparator />}
              <BreadcrumbItem className={cn("min-w-0", index === 0 && "shrink-0")}>
                {crumb.link ? (
                  <BreadcrumbLink render={crumb.link} className={cn("truncate", crumb.className)}>
                    {crumb.label}
                  </BreadcrumbLink>
                ) : (
                  <span className={cn("truncate", crumb.className)}>{crumb.label}</span>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {children}
    </div>
  );
}
