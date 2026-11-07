import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@ofrecord/ui/components/breadcrumb";
import { Separator } from "@ofrecord/ui/components/separator";
import { SidebarTrigger, useSidebar } from "@ofrecord/ui/components/sidebar";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { NotHere } from "@/components/empty-states";
import { KeyTip } from "@/components/key-tip";
import { PageLoading } from "@/components/page-loading";
import { SIDEBAR_KEY } from "@/lib/actions";
import { firstView } from "@/lib/case-list";
import { managesProject, useSession } from "@/lib/session";
import { type Project, useProject } from "@/lib/tables";
import { pageTitle, useDocumentTitle } from "@/lib/title";
import { PaletteButton } from "./command-palette";

export type Crumb = { label: string; link?: ReactElement };

/**
 * A page under a project: its header, then `heading`, which takes focus by `headingId`, with
 * `subtitle` tight under it, over `children`; with no `heading`, the page while it is read, or
 * `missing` when its address names nothing.
 */
export function ProjectPage({
  crumbs,
  heading,
  headingId,
  headingEditor,
  subtitle,
  actions,
  missing,
  children,
}: {
  crumbs: Crumb[];
  heading?: string;
  headingId?: string;
  /** The heading as a field, in its place and at its size, while it is renamed. */
  headingEditor?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  missing?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <>
      <PageHeader actions={actions} crumbs={crumbs} />
      <div
        // A page that scrolls is reached by keyboard, even with nothing in it that takes focus;
        // while it loads there is nothing to scroll.
        tabIndex={heading ? 0 : undefined}
        className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto"
      >
        {/* A reading page's one column, centred as the settings' is; a list fills the width. */}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 text-sm md:px-8">
          {heading ? (
            <>
              <div className="flex flex-col gap-1">
                {headingEditor || <PageHeading id={headingId}>{heading}</PageHeading>}
                {subtitle}
              </div>
              {children}
            </>
          ) : missing ? (
            <NotHere title={missing} />
          ) : (
            <PageLoading />
          )}
        </div>
      </div>
    </>
  );
}

/**
 * A project's list while it is read, for a route's pending state: its header with `actions`, its
 * name for a screen reader, and the loading bar.
 */
export function ProjectListLoading({ title, actions }: { title: string; actions?: ReactNode }) {
  const project = useProject();
  return (
    <>
      <PageHeader crumbs={[{ label: project.name }, { label: title }]} actions={actions} />
      <h1 className="sr-only">{title}</h1>
      <PageLoading />
    </>
  );
}

/** A project page's states while it loads and when its address names nothing, under `useCrumbs`. */
export function projectPageStates(useCrumbs: (project: Project) => Crumb[], missing: string) {
  const Placeholder = ({ missing }: { missing?: string }) => (
    <ProjectPage crumbs={useCrumbs(useProject())} missing={missing} />
  );
  return {
    pendingComponent: () => <Placeholder />,
    notFoundComponent: () => <Placeholder missing={missing} />,
  };
}

const casesLink = (slug: string) => (
  <Link to="/projects/$projectSlug/cases" params={{ projectSlug: slug }} search={firstView} />
);

/** The project, linking to its cases. */
export const projectCrumb = ({ name, slug }: Project): Crumb => ({
  label: name,
  link: casesLink(slug),
});

/** A project's cases, under the project. */
export const casesCrumbs = ({ name, slug }: Project): Crumb[] => [
  { label: name },
  { label: "Cases", link: casesLink(slug) },
];

/**
 * Where a page of a project's definitions sits, then `trail`, less what it leaves out: from the
 * settings to the project's, or, for a reader who does not configure the project, from its cases.
 */
function useProjectCrumbs(project: Project, trail: (Crumb | "" | undefined)[]): Crumb[] {
  return [
    ...(managesProject(useSession(), project.id)
      ? [
          { label: "Settings" },
          { label: "Projects", link: <Link to="/settings/projects" /> },
          {
            label: project.name,
            link: <Link to="/settings/projects/$slug" params={{ slug: project.slug }} />,
          },
        ]
      : [projectCrumb(project)]),
    ...trail.filter((crumb): crumb is Crumb => !!crumb),
  ];
}

/** Where a definition's pages sit: under its project's, then the definition, by its page's `link`, then `last`. */
export const useDefinitionCrumbs = (
  project: Project,
  definition?: { name: string; link: ReactElement },
  last?: string,
) =>
  useProjectCrumbs(project, [
    definition && { label: definition.name, link: definition.link },
    last && { label: last },
  ]);

/**
 * The sidebar's trigger, a vertical rule, and where the page sits, as shadcn's site header draws it,
 * from its Project down; each crumb above the page
 * is rendered by its `link`, and `children` follow; the page's `actions` end the row, then the
 * command palette's control. On a phone the trail is its last link, the way back, or without
 * one, the page, since the sidebar names the Project.
 */
export function PageHeader({
  crumbs,
  title,
  children,
  actions,
  palette,
}: {
  crumbs: Crumb[];
  /** The document's title, where the page names itself better than its last crumb (`pageTitle`). */
  title?: string | undefined;
  children?: ReactNode;
  actions?: ReactNode;
  /** The palette control's classes, as where a page hides it. */
  palette?: string;
}) {
  useDocumentTitle(pageTitle(crumbs, title));
  const back = crumbs.findLastIndex((crumb, index) => crumb.link && index < crumbs.length - 1);
  const phoneHides = (index: number) =>
    back < 0 ? index === 0 && crumbs.length > 1 : index !== back;
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      <SidebarToggle />
      <Separator
        orientation="vertical"
        className="mr-1 data-vertical:h-4 data-vertical:self-center"
      />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {crumbs.map((crumb, index) => (
            <Fragment
              // biome-ignore lint/suspicious/noArrayIndexKey: a crumb is its place in the trail, and two may share a name
              key={index}
            >
              {index > 0 && (
                <BreadcrumbSeparator className={back >= 0 || index === 1 ? "max-md:hidden" : ""} />
              )}
              <BreadcrumbItem className={phoneHides(index) ? "min-w-0 max-md:hidden" : "min-w-0"}>
                {index === crumbs.length - 1 ? (
                  <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                ) : crumb.link ? (
                  <BreadcrumbLink render={crumb.link} className="truncate pointer-coarse:py-3">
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
        <PaletteButton className={palette} header />
      </div>
    </header>
  );
}

/** The sidebar's toggle, its tip saying what it does now and its key, `[` (Linear's). */
function SidebarToggle() {
  const { isMobile, open } = useSidebar();
  // Keys are not shown below 768 px (KB-6), and a phone's tap needs no tip.
  if (isMobile) return <SidebarTrigger aria-label="Toggle sidebar" touch />;
  return (
    <KeyTip label={open ? "Collapse sidebar" : "Expand sidebar"} bound={SIDEBAR_KEY}>
      <SidebarTrigger aria-label="Toggle sidebar" touch />
    </KeyTip>
  );
}

/** A page's heading, which `focusShown` moves focus to by its id. */
export const PageHeading = ({ id, children }: { id: string | undefined; children: ReactNode }) => (
  <h1
    id={id}
    tabIndex={-1}
    className="min-w-0 text-lg font-semibold tracking-tight break-words outline-none"
  >
    {children}
  </h1>
);
