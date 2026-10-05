import { buttonVariants } from "@ofrecord/ui/components/button";
import { Item } from "@ofrecord/ui/components/item";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { ActorName } from "@/components/actor-name";
import { NoMatches } from "@/components/empty-states";
import { type Fact, Facts } from "@/components/facts";
import { Section } from "@/components/section";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { PageHeader } from "@/components/shell/page-header";
import { firstView } from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { formatDateTime } from "@/lib/format";
import { hasDraft } from "@/lib/process-drafts";
import { managesProject, mayRun, useSession } from "@/lib/session";
import {
  type ProcessListItem,
  type ProcessVersion,
  type Project,
  processList,
  versionList,
} from "@/lib/tables";
import { DefinitionView } from "./definition-view";
import { OpenCases } from "./open-cases";
import { Changes, ProcessReport } from "./report";

/**
 * What a process's pages read, found by its slug among the Project's processes: its versions, the
 * current one among them. Answers the process and its versions.
 */
export async function loadProcessPage(queryClient: QueryClient, projectId: string, slug: string) {
  const { items } = await queryClient.ensureQueryData(processList(projectId));
  const process = items.find((p) => p.slug === slug);
  if (!process) throw notFound();
  const versions = await queryClient.ensureQueryData(versionList(projectId, process.id));
  return { process, versions: versions.items };
}

/** Found by the loader, which answers not found for a slug no process has. */
export function useProcess(project: Project, slug: string) {
  const process = useSuspenseQuery(processList(project.id)).data.items.find(
    (p) => p.slug === slug,
  ) as ProcessListItem;
  const versions = useSuspenseQuery(versionList(project.id, process.id)).data.items;
  return { process, versions, params: { projectSlug: project.slug, processSlug: process.slug } };
}

/**
 * Where a process's page sits: from the settings to the project's, then the process, and `last`
 * when one of its pages is open; for a reader who does not configure the project, from the
 * project's cases.
 */
export function useProcessCrumbs(project: Project, process?: ProcessListItem, last?: string) {
  const projectSlug = project.slug;
  return [
    ...(managesProject(useSession(), project.id)
      ? [
          { label: "Settings" },
          { label: "Projects", link: <Link to="/settings/projects" /> },
          {
            label: project.name,
            link: <Link to="/settings/projects/$slug" params={{ slug: projectSlug }} />,
          },
        ]
      : [
          {
            label: project.name,
            link: (
              <Link to="/projects/$projectSlug/cases" params={{ projectSlug }} search={firstView} />
            ),
          },
        ]),
    ...(process
      ? [
          {
            label: process.name,
            link: (
              <Link
                to="/projects/$projectSlug/processes/$processSlug"
                params={{ projectSlug, processSlug: process.slug }}
              />
            ),
          },
        ]
      : []),
    ...(last ? [{ label: last }] : []),
  ];
}

/**
 * A process's page under its crumbs, a version's when `version` is given, with `actions` in the
 * header; then its name over `children`. Without `process`, a placeholder.
 */
function Page({
  project,
  process,
  version,
  actions,
  children,
}: {
  project: Project;
  process?: ProcessListItem;
  version?: number;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader
        actions={actions}
        crumbs={useProcessCrumbs(
          project,
          process,
          version === undefined ? undefined : `Version ${version}`,
        )}
      />
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
        <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 text-sm md:px-8">
          {process && (
            <h1
              id="process-heading"
              tabIndex={-1}
              className="min-w-0 text-xl font-semibold tracking-tight break-words outline-none"
            >
              {process.name}
            </h1>
          )}
          {children}
        </div>
      </div>
    </>
  );
}

/** A process's page while it is read, or with `missing` when its address names none: the header stays. */
export const ProcessPlaceholder = ({
  project,
  missing,
}: {
  project: Project;
  missing?: string;
}) => (
  <Page project={project}>
    {missing ? <NoMatches title={missing} /> : <Skeleton aria-busy className="h-24 w-full" />}
  </Page>
);

/** When a version was saved, by whom, and how many open cases run on it, `cases` linking to them. */
const versionFacts = (version: ProcessVersion, cases?: ReactNode): Fact[] => [
  ["Saved", formatDateTime(version.created_at)],
  ["Saved by", <ActorName key="by" id={version.saved_by_actor_id} />],
  ["Open cases", cases ?? version.open_cases],
];

/** Whether the reader may move a project's open cases to its processes' current versions. */
const useMigrates = (project: Project) => mayRun(useSession(), "migrate-case", project.id);

/**
 * One version: when it was saved and what it changed, then `children`, then its report as saved
 * and its definition.
 */
function Version({ version, children }: { version: ProcessVersion; children: ReactNode }) {
  return (
    <section aria-labelledby="version-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h2 id="version-heading" className="text-lg font-semibold">
          Version {version.version_number}
        </h2>
        <Facts facts={versionFacts(version)} />
      </div>
      <Section title="What changed" level={3}>
        {version.changes.length ? <Changes changes={version.changes} /> : <p>No changes</p>}
      </Section>
      {children}
      <ProcessReport report={version.verification_report} headingLevel={3} />
      <DefinitionView definition={version.definition} sentences={version.sentences} />
    </section>
  );
}

/**
 * A process (docs/client-architecture.md, The process editor): its current version read-only,
 * every version newest first, then the current one's report and definition.
 */
export function ProcessPage({ project, slug }: { project: Project; slug: string }) {
  const session = useSession();
  const { process, versions, params } = useProcess(project, slug);
  const current = versions.find((v) => v.id === process.current_version_id);
  const editable = !project.archived_at && mayRun(session, "save-process-version", project.id);
  const navigate = useNavigate();
  const migrates = useMigrates(project);
  usePaletteGroups(
    useMemo(
      () =>
        editable
          ? [
              {
                value: "Process",
                items: [
                  {
                    value: "edit-process",
                    label: "Edit process",
                    run: async () => {
                      await navigate({
                        to: "/projects/$projectSlug/processes/$processSlug/edit",
                        params: { projectSlug: project.slug, processSlug: process.slug },
                      });
                      focusShown(document.getElementById("editor-heading"));
                    },
                  },
                ],
              },
            ]
          : [],
      [editable, navigate, project.slug, process.slug],
    ),
  );
  return (
    <Page
      project={project}
      process={process}
      actions={
        editable && (
          <Link
            to="/projects/$projectSlug/processes/$processSlug/edit"
            params={params}
            className={buttonVariants({ variant: "outline", touch: true })}
          >
            {hasDraft(session, process.id) ? "Continue editing" : "Edit"}
          </Link>
        )
      }
    >
      {current ? (
        <Version version={current}>
          <Section title="Versions" level={3}>
            <ul aria-label="Versions" className="-mx-3 flex flex-col">
              {versions.map((v) => (
                <Item
                  key={v.id}
                  render={<li />}
                  className="items-start max-md:flex-col max-md:gap-1"
                >
                  <div className="flex min-w-32 gap-2">
                    {v === current ? (
                      <>
                        <span className="font-medium">Version {v.version_number}</span>
                        <span className="text-muted-foreground">Current</span>
                      </>
                    ) : (
                      <Link
                        to="/projects/$projectSlug/processes/$processSlug/versions/$number"
                        params={{ ...params, number: String(v.version_number) }}
                        className="font-medium underline-offset-4 hover:underline max-md:py-3"
                      >
                        Version {v.version_number}
                      </Link>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <Facts
                      facts={versionFacts(
                        v,
                        migrates && v !== current && v.open_cases > 0 ? (
                          <Link
                            to="/projects/$projectSlug/processes/$processSlug/versions/$number"
                            params={{ ...params, number: String(v.version_number) }}
                            hash="open-cases"
                            className="underline underline-offset-4 max-md:py-3"
                          >
                            {v.open_cases}
                          </Link>
                        ) : undefined,
                      )}
                    />
                  </div>
                </Item>
              ))}
            </ul>
          </Section>
        </Version>
      ) : (
        <p className="text-muted-foreground">No version yet</p>
      )}
    </Page>
  );
}

/**
 * A version by its number, read-only, with its report as it was saved; an earlier one with open
 * cases lists them, to a reader who may move them to the current version.
 */
export function VersionPage({
  project,
  slug,
  number,
}: {
  project: Project;
  slug: string;
  number: number;
}) {
  const { process, versions, params } = useProcess(project, slug);
  const version = versions.find((v) => v.version_number === number) as ProcessVersion;
  const { current_version_id: currentId, current_version_number: currentNumber } = process;
  const earlier = version.id !== currentId;
  const migrates = useMigrates(project);
  return (
    <Page project={project} process={process} version={number}>
      <Version version={version}>
        {earlier && (
          <Link
            to="/projects/$projectSlug/processes/$processSlug"
            params={params}
            className="self-start underline underline-offset-4 max-md:py-3"
          >
            Current version: {currentNumber}
          </Link>
        )}
        {earlier && migrates && currentId && currentNumber !== null && (
          <OpenCases
            key={version.id}
            project={project}
            processId={process.id}
            version={version}
            current={{ id: currentId, number: currentNumber }}
          />
        )}
      </Version>
    </Page>
  );
}
