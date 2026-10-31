import { buttonVariants } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { codeToSet } from "@/components/case/access-codes";
import { landingTurn } from "@/components/case/decide-control";
import { IntakeForm } from "@/components/case/intake-form";
import { ProcessChoice } from "@/components/cases/process-choice";
import { EnableTemplateLink, NotHere } from "@/components/empty-states";
import { PageLoading } from "@/components/page-loading";
import { casesCrumbs, PageHeader } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { firstView } from "@/lib/case-list";
import { newCaseSearch, processOptions, processToStart, startableProcesses } from "@/lib/intake";
import { rememberLastProcess, useStartsElsewhere } from "@/lib/new-case";
import { mayRun, mayStartCase, useSession } from "@/lib/session";
import { projectList, useProject } from "@/lib/tables";
import { say } from "@/lib/toasts";

/**
 * A new case, from the intake form of the process a case starts under, the only one or the one the
 * address names, else a choice of them: a page, so Back leaves it and a link reaches it. A started
 * case replaces it in the history, so Back from the case returns to the list.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/new")({
  validateSearch: newCaseSearch,
  loaderDeps: ({ search }) => ({ process: search.process }),
  loader: async ({ context: { queryClient, project, session }, deps }) => {
    if (!mayStartCase(session, project)) return;
    const startable = (await queryClient.ensureQueryData(startableProcesses(project.id))).items;
    const process = processToStart(startable, deps.process);
    if (!process) return;
    await queryClient.ensureQueryData(processOptions(project.id, process.id));
  },
  pendingComponent: () => (
    <Page>
      <PageLoading what={Route.useSearch().process ? "form" : "processes"} />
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
  const startable = useSuspenseQuery(startableProcesses(project.id)).data.items;
  const search = Route.useSearch();
  const projects = useSuspenseQuery(projectList).data.items;
  const elsewhere = useStartsElsewhere(session, projects, project.id);
  const process = processToStart(startable, search.process);
  if (process)
    return (
      <StartForm
        processId={process.id}
        back={search.from === "new" ? "new" : startable.length > 1 ? "project" : undefined}
      />
    );
  return startable.length ? (
    <ProcessChoice projectSlug={project.slug} processes={startable} elsewhere={elsewhere} />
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

/**
 * The intake form of a process, its name a link `back` to the choice it was made from: New case
 * across the Projects, or the Project's own when several can start a case there.
 */
function StartForm({
  processId,
  back,
}: {
  processId: string;
  back?: "new" | "project" | undefined;
}) {
  const project = useProject();
  const organizationId = useSession().organization.id;
  const navigate = Route.useNavigate();
  const { process, current_version, intake_form, object_attributes } = useSuspenseQuery(
    processOptions(project.id, processId),
  ).data;
  if (!intake_form) return <NoProcess />;
  const definition = current_version?.definition;
  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">New case</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">
        {back === "new" ? (
          <Link to="/new" className={textLink}>
            {process.name}
          </Link>
        ) : back === "project" ? (
          <Link
            to="/projects/$projectSlug/cases/new"
            params={{ projectSlug: project.slug }}
            className={textLink}
          >
            {process.name}
          </Link>
        ) : (
          process.name
        )}
      </p>
      <IntakeForm
        // By the process: a version saved while the reader types leaves what they typed.
        key={process.id}
        project={project}
        processId={process.id}
        schema={intake_form.schema}
        attributes={object_attributes}
        form={definition?.intake}
        checks={definition?.forms?.find((f) => f.form === definition.intake)?.checks}
        definition={definition}
        onStarted={async (detail) => {
          rememberLastProcess(organizationId, project.slug, process.slug);
          // A submit says whom the case went to; the case then opens (wave 7).
          if (detail.sent) say(detail.sent);
          // The case opens on an access code to set first, its field focused (wave 7), else on
          // what it asks of the reader first, with focus on its control.
          const code = codeToSet(detail);
          const lead = code ? undefined : landingTurn(detail.evaluation);
          await navigate({
            to: "/projects/$projectSlug/cases/$caseId",
            params: { projectSlug: project.slug, caseId: detail.case.id },
            search: code
              ? { requirement: code, act: "set-code" }
              : lead
                ? { requirement: lead.requirementId }
                : {},
            replace: true,
          });
          lead?.focus();
        }}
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
