import { Item } from "@ofrecord/ui/components/item";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ActorName } from "@/components/actor-name";
import { NoMatches } from "@/components/empty-states";
import { type Fact, Facts } from "@/components/facts";
import { Section } from "@/components/section";
import { PageHeader } from "@/components/shell/page-header";
import { firstView } from "@/lib/case-list";
import { formatDateTime } from "@/lib/format";
import { managesProject, useSession } from "@/lib/session";
import {
  documentTypeList,
  type ProcessListItem,
  type ProcessVersion,
  type Project,
  policyList,
  processList,
  versionList,
} from "@/lib/tables";
import { DefinitionView } from "./definition-view";
import { ProcessReport } from "./report";

/**
 * What a process's pages read, found by its slug among the Project's processes: its versions, the
 * current one among them, and the names its definition cites. Answers the versions.
 */
export async function loadProcessPage(queryClient: QueryClient, projectId: string, slug: string) {
  const { items } = await queryClient.ensureQueryData(processList(projectId));
  const process = items.find((p) => p.slug === slug);
  if (!process) throw notFound();
  const [versions] = await Promise.all([
    queryClient.ensureQueryData(versionList(projectId, process.id)),
    queryClient.ensureQueryData(policyList(projectId)),
    queryClient.ensureQueryData(documentTypeList),
  ]);
  return versions.items;
}

/** Found by the loader, which answers not found for a slug no process has. */
function useProcess(project: Project, slug: string) {
  const process = useSuspenseQuery(processList(project.id)).data.items.find(
    (p) => p.slug === slug,
  ) as ProcessListItem;
  const versions = useSuspenseQuery(versionList(project.id, process.id)).data.items;
  return { process, versions, params: { projectSlug: project.slug, processSlug: process.slug } };
}

/**
 * A process's page: its crumbs from the settings to the project's, then the process, and a version
 * when one is open, or for a reader who does not configure the project from the project's cases;
 * then its name over `children`. Without `process`, a placeholder.
 */
function Page({
  project,
  process,
  version,
  children,
}: {
  project: Project;
  process?: ProcessListItem;
  version?: number;
  children: ReactNode;
}) {
  const projectSlug = project.slug;
  return (
    <>
      <PageHeader
        crumbs={[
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
                    <Link
                      to="/projects/$projectSlug/cases"
                      params={{ projectSlug }}
                      search={firstView}
                    />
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
          ...(version === undefined ? [] : [{ label: `Version ${version}` }]),
        ]}
      />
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

/** When a version was saved, by whom, and how many open cases run on it. */
const versionFacts = (version: ProcessVersion): Fact[] => [
  ["Saved", formatDateTime(version.created_at)],
  ["Saved by", <ActorName key="by" id={version.saved_by_actor_id} />],
  ["Open cases", version.open_cases],
];

/** One version: when it was saved, then `children`, then its report as saved and its definition. */
function Version({
  project,
  version,
  children,
}: {
  project: Project;
  version: ProcessVersion;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby="version-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h2 id="version-heading" className="text-lg font-semibold">
          Version {version.version_number}
        </h2>
        <Facts facts={versionFacts(version)} />
      </div>
      {children}
      <ProcessReport report={version.verification_report} headingLevel={3} />
      <DefinitionView definition={version.definition} projectId={project.id} />
    </section>
  );
}

/**
 * A process (docs/client-architecture.md, The process editor): its current version read-only,
 * every version newest first, then the current one's report and definition.
 */
export function ProcessPage({ project, slug }: { project: Project; slug: string }) {
  const { process, versions, params } = useProcess(project, slug);
  const current = versions.find((v) => v.id === process.current_version_id);
  return (
    <Page project={project} process={process}>
      {current ? (
        <Version project={project} version={current}>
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
                    <Facts facts={versionFacts(v)} />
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

/** A version by its number, read-only, with its report as it was saved. */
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
  return (
    <Page project={project} process={process} version={number}>
      <Version project={project} version={version}>
        {version.id !== process.current_version_id && (
          <Link
            to="/projects/$projectSlug/processes/$processSlug"
            params={params}
            className="self-start underline underline-offset-4 max-md:py-3"
          >
            Current version: {process.current_version_number}
          </Link>
        )}
      </Version>
    </Page>
  );
}
