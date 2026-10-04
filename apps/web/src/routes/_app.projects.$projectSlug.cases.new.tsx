import { buttonVariants } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IntakeForm } from "@/components/case/intake-form";
import { MayNotStartCases, NoProcessToStart } from "@/components/empty-states";
import { PageHeader } from "@/components/shell/page-header";
import { firstView } from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { processOptions, startableProcesses } from "@/lib/intake";
import { mayRun, useSession } from "@/lib/session";

/**
 * A new case, from the intake form of the Project's first process a case can start under: a page,
 * so Back leaves it and a link reaches it. A started case replaces it in the history, so Back from
 * the case returns to the list.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/new")({
  loader: async ({ context: { queryClient, project, session } }) => {
    if (!mayRun(session, "start-case", project.id)) return;
    const [process] = (await queryClient.ensureQueryData(startableProcesses(project.id))).items;
    if (process) await queryClient.ensureQueryData(processOptions(project.id, process.id));
  },
  pendingComponent: () => (
    <Page>
      <div aria-busy="true" className="flex max-w-2xl flex-col gap-3">
        <span className="sr-only">Loading the form</span>
        <Skeleton className="mb-7 h-7 w-32" />
        {[0, 1, 2, 3].map((n) => (
          <Skeleton key={n} className="mb-4 h-8 w-full max-md:h-11" />
        ))}
        <Skeleton className="h-8 w-24 max-md:h-11 max-md:w-full" />
      </div>
    </Page>
  ),
  component: NewCasePage,
});

function NewCasePage() {
  const { project } = Route.useRouteContext();
  const list = (
    <Link
      to="/projects/$projectSlug/cases"
      params={{ projectSlug: project.slug }}
      search={firstView}
      className={buttonVariants({ variant: "outline" })}
    >
      Back to cases
    </Link>
  );
  return (
    <Page>
      {mayRun(useSession(), "start-case", project.id) ? (
        <Start />
      ) : (
        <MayNotStartCases project={project.name} back={list} />
      )}
    </Page>
  );
}

function Start() {
  const { project } = Route.useRouteContext();
  const session = useSession();
  const [process] = useSuspenseQuery(startableProcesses(project.id)).data.items;
  return process ? (
    <StartForm processId={process.id} />
  ) : (
    <NoProcessToStart
      project={project.name}
      setUp={
        mayRun(session, "enable-template", project.id) && (
          <Link
            to="/settings/projects/$slug"
            params={{ slug: project.slug }}
            className={buttonVariants()}
          >
            Enable a template
          </Link>
        )
      }
    />
  );
}

function StartForm({ processId }: { processId: string }) {
  const { project } = Route.useRouteContext();
  const navigate = Route.useNavigate();
  const { process, intake_form } = useSuspenseQuery(processOptions(project.id, processId)).data;
  if (!intake_form) return <NoProcessToStart project={project.name} />;
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">New case</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">{process.name}</p>
      <IntakeForm
        // By the process: a version saved while the reader types leaves what they typed.
        key={process.id}
        project={project}
        processId={process.id}
        schema={intake_form.schema}
        onStarted={async (detail) => {
          await navigate({
            to: "/projects/$projectSlug/cases/$caseId",
            params: { projectSlug: project.slug, caseId: detail.case.id },
            replace: true,
          });
          focusShown(null);
        }}
      />
    </>
  );
}

/** From the Project to its cases, then the new case. */
function Page({ children }: { children: ReactNode }) {
  const { project } = Route.useRouteContext();
  return (
    <>
      <PageHeader
        crumbs={[
          { label: project.name },
          {
            label: "Cases",
            link: (
              <Link
                to="/projects/$projectSlug/cases"
                params={{ projectSlug: project.slug }}
                search={firstView}
              />
            ),
          },
          { label: "New case" },
        ]}
      />
      <div className="px-4 py-6 md:px-8">{children}</div>
    </>
  );
}
