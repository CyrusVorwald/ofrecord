import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ProcessCatalog } from "@/components/cases/process-choice";
import { RouteLoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { onlyProcess, startableAcross } from "@/lib/intake";
import { mayStartCase, type Session } from "@/lib/session";
import { organizationProcessList, type Project, projectList } from "@/lib/tables";

/** The search New case filters by, kept in the address so Back returns to it. */
const validateSearch = ({ q }: Record<string, unknown>): { q?: string } =>
  typeof q === "string" && q.trim() !== "" ? { q: q.trim() } : {};

const startable = (
  session: Session,
  projects: Project[],
  processes: Parameters<typeof startableAcross>[1],
) => startableAcross(projects, processes, (project) => mayStartCase(session, project));

/**
 * New case across the Projects (wave 7, CMP-8): every process the reader may start a case under,
 * under its Project's name, searchable, each opening the Project's new case form, as ServiceNow's
 * catalog lists what one may order and Ramp's Request lists its programs. One process opens its
 * form at once. The sidebar's New case, the palette, and C reach it off a Project.
 */
export const Route = createFileRoute("/_app/new")({
  validateSearch,
  loader: async ({ context: { queryClient, session, projects } }) => {
    const all = await queryClient.ensureQueryData(organizationProcessList);
    const only = onlyProcess(startable(session, projects, all.items));
    if (only)
      throw redirect({
        to: "/projects/$projectSlug/cases/new",
        params: { projectSlug: only.projectSlug },
        search: { process: only.process.slug },
        replace: true,
      });
  },
  pendingComponent: () => (
    <Page>
      <PageLoading what="processes" />
    </Page>
  ),
  errorComponent: ({ error }) => (
    <Page>
      <RouteLoadError what="New case" error={error} />
    </Page>
  ),
  component: NewCasePage,
});

function NewCasePage() {
  const { session } = Route.useRouteContext();
  // Read as they are now, a Project renamed or added while the page is open included; `_app`
  // read them first, so this never waits. The loader's redirect uses the copy taken at navigation.
  const projects = useSuspenseQuery(projectList).data.items;
  const { q } = Route.useSearch();
  const navigate = Route.useNavigate();
  const processes = useSuspenseQuery(organizationProcessList).data.items;
  return (
    <Page>
      <ProcessCatalog
        groups={startable(session, projects, processes)}
        mayStart={projects.some((p) => mayStartCase(session, p))}
        q={q}
        onSearch={(next, replace) => void navigate({ search: next ? { q: next } : {}, replace })}
      />
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader crumbs={[{ label: "New case" }]} />
      <div className="px-4 py-6 md:px-8">{children}</div>
    </>
  );
}
