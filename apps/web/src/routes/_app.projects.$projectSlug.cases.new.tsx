import { buttonVariants } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IntakeForm } from "@/components/case/intake-form";
import { EnableTemplateLink, NotHere } from "@/components/empty-states";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { firstView } from "@/lib/case-list";
import { fieldOfForm, processOptions, startableProcesses } from "@/lib/intake";
import { mayRun, mayStartCase, useSession } from "@/lib/session";
import { records, useProject } from "@/lib/tables";

/**
 * A new case, from the intake form of the Project's first process a case can start under: a page,
 * so Back leaves it and a link reaches it. A started case replaces it in the history, so Back from
 * the case returns to the list.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/new")({
  loader: async ({ context: { queryClient, project, session } }) => {
    if (!mayStartCase(session, project)) return;
    const [process] = (await queryClient.ensureQueryData(startableProcesses(project.id))).items;
    if (!process) return;
    const read = await queryClient.ensureQueryData(processOptions(project.id, process.id));
    // A record field's records, read before the form shows, so focus stays where it lands.
    const objects = (read.intake_form?.schema.fields ?? []).flatMap(
      (f) => fieldOfForm(f, read.object_attributes).objectId ?? [],
    );
    await Promise.all(
      objects.map((object_id) =>
        queryClient.ensureQueryData(records.listOptions({ object_id, limit: 200 })),
      ),
    );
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
  const project = useProject();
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
      {mayStartCase(useSession(), project) ? (
        <Start />
      ) : (
        <NotHere
          title={`You cannot start cases in ${project.name}`}
          description={
            project.archived_at
              ? `${project.name} is archived, so no case starts in it.`
              : `Ask an administrator of ${project.name} for a role that can start cases.`
          }
          action={list}
        />
      )}
    </Page>
  );
}

function Start() {
  const project = useProject();
  const session = useSession();
  const [process] = useSuspenseQuery(startableProcesses(project.id)).data.items;
  return process ? (
    <StartForm processId={process.id} />
  ) : (
    <NoProcess
      setUp={
        mayRun(session, "enable-template", project.id) && (
          <EnableTemplateLink projectSlug={project.slug} />
        )
      }
    />
  );
}

/** No process to start a case under: the way to `setUp` one, or whom to ask. */
function NoProcess({ setUp }: { setUp?: ReactNode }) {
  const project = useProject();
  return (
    <NotHere
      title="Cases cannot be started here yet"
      description={!setUp && `Ask an administrator of ${project.name} to set up a process.`}
      action={setUp}
    />
  );
}

function StartForm({ processId }: { processId: string }) {
  const project = useProject();
  const navigate = Route.useNavigate();
  const { process, current_version, intake_form, object_attributes } = useSuspenseQuery(
    processOptions(project.id, processId),
  ).data;
  if (!intake_form) return <NoProcess />;
  const definition = current_version?.definition;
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
        attributes={object_attributes}
        form={definition?.intake}
        checks={definition?.forms?.find((f) => f.form === definition.intake)?.checks}
        onStarted={(detail) =>
          navigate({
            to: "/projects/$projectSlug/cases/$caseId",
            params: { projectSlug: project.slug, caseId: detail.case.id },
            replace: true,
          })
        }
      />
    </>
  );
}

/** From the Project to its cases, then the new case. */
function Page({ children }: { children: ReactNode }) {
  const project = useProject();
  return (
    <>
      <PageHeader crumbs={[...casesCrumbs(project), { label: "New case" }]} />
      <div className="px-4 py-6 md:px-8">{children}</div>
    </>
  );
}
