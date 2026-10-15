import { cn } from "@ofrecord/ui/lib/utils";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { Fact } from "@/components/facts";
import { AttributeList } from "@/components/objects/attribute-list";
import { Section } from "@/components/section";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { useEditEntry, useSaveRefusal } from "@/components/version-editor";
import {
  CurrentVersionLink,
  savedFacts,
  VersionSection,
  VersionsList,
} from "@/components/versions-list";
import { PinnedViews } from "@/components/views/pinned-views";
import { everyCheck } from "@/lib/check-draft";
import { mayRun, useSession } from "@/lib/session";
import {
  attributeList,
  objectList,
  type ProcessListItem,
  type ProcessVersion,
  type Project,
  processList,
  versionList,
} from "@/lib/tables";
import { DecisionMeasures } from "./decision-measures";
import { DefinitionView, Group } from "./definition-view";
import { CheckAccuracy, ProcessHealth } from "./figures";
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

/** The process page reads its own attributes too, and the objects a record attribute may be of. */
export async function loadProcessAttributes(
  queryClient: QueryClient,
  projectId: string,
  processId: string,
) {
  await Promise.all([
    queryClient.ensureQueryData(attributeList({ process_id: processId })),
    queryClient.ensureQueryData(objectList(projectId)),
  ]);
}

/** Found by the loader, which answers not found for a slug no process has. */
export function useProcess(project: Project, slug: string) {
  const process = useSuspenseQuery(processList(project.id)).data.items.find(
    (p) => p.slug === slug,
  ) as ProcessListItem;
  const versions = useSuspenseQuery(versionList(project.id, process.id)).data.items;
  const params = { projectSlug: project.slug, processSlug: process.slug };
  const link = <Link to="/projects/$projectSlug/processes/$processSlug" params={params} />;
  return { process, versions, params, crumb: { name: process.name, link } };
}

/** When a version was saved, by whom, and how many open cases run on it, `cases` linking to them. */
const versionFacts = (version: ProcessVersion, cases?: ReactNode): Fact[] => [
  ...savedFacts(version),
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
    <VersionSection number={version.version_number} facts={versionFacts(version)}>
      <Section title="What changed" level={3}>
        {version.changes.length ? <Changes changes={version.changes} /> : <p>No changes</p>}
      </Section>
      {children}
      <ProcessReport report={version.verification_report} headingLevel={3} />
      <DefinitionView definition={version.definition} sentences={version.sentences} />
    </VersionSection>
  );
}

/**
 * A process (docs/client-architecture.md, The process editor): how decisions are going first, to a
 * reader who may read it, then its current version read-only,
 * every version newest first, then the current one's report and definition, its attributes, and,
 * to a reader who may read each, its checks' figures, when it has a check, and its health.
 */
export function ProcessPage({ project, slug }: { project: Project; slug: string }) {
  const session = useSession();
  const { process, versions, params, crumb } = useProcess(project, slug);
  const current = versions.find((v) => v.id === process.current_version_id);
  const editable = useSaveRefusal(project, process, "process") === null;
  const navigate = useNavigate();
  const migrates = useMigrates(project);
  const edit = useEditEntry({
    editable,
    kind: "process",
    id: process.id,
    group: "Process",
    label: "Edit process",
    link: (p) => (
      <Link to="/projects/$projectSlug/processes/$processSlug/edit" params={params} {...p} />
    ),
    open: () => navigate({ to: "/projects/$projectSlug/processes/$processSlug/edit", params }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb)}
      heading={process.name}
      headingId="process-heading"
      actions={edit}
    >
      {mayRun(session, "get-process-health", project.id) && (
        <DecisionMeasures
          projectId={project.id}
          projectSlug={project.slug}
          processId={process.id}
        />
      )}
      <PinnedViews project={project} page={{ process_id: process.id }} />
      {current ? (
        <Version version={current}>
          <VersionsList
            versions={versions}
            currentId={process.current_version_id}
            link={(v, p) => (
              <Link
                to="/projects/$projectSlug/processes/$processSlug/versions/$number"
                params={{ ...params, number: String(v.version_number) }}
                {...p}
              />
            )}
            facts={(v) =>
              versionFacts(
                v,
                migrates && v !== current && v.open_cases > 0 ? (
                  <Link
                    to="/projects/$projectSlug/processes/$processSlug/versions/$number"
                    params={{ ...params, number: String(v.version_number) }}
                    hash="open-cases"
                    className={cn(textLink, "max-md:min-w-11 max-md:justify-center")}
                  >
                    {v.open_cases}
                  </Link>
                ) : undefined,
              )
            }
          />
        </Version>
      ) : (
        <p className="text-muted-foreground">No version yet.</p>
      )}
      <Group
        level={2}
        title="Attributes"
        sentence="The process's own facts, beside those of its object, which a requirement may test."
      >
        <AttributeList
          owner={{ process_id: process.id }}
          projectId={project.id}
          editable={!project.archived_at && mayRun(session, "create-attribute", project.id)}
        />
      </Group>
      {current &&
        everyCheck(current.definition).length > 0 &&
        mayRun(session, "get-check-accuracy", project.id) && (
          <CheckAccuracy projectId={project.id} processId={process.id} />
        )}
      {mayRun(session, "get-process-health", project.id) && (
        <ProcessHealth projectId={project.id} processId={process.id} projectSlug={project.slug} />
      )}
    </ProjectPage>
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
  const { process, versions, params, crumb } = useProcess(project, slug);
  const version = versions.find((v) => v.version_number === number) as ProcessVersion;
  const { current_version_id: currentId, current_version_number: currentNumber } = process;
  const earlier = version.id !== currentId;
  const migrates = useMigrates(project);
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb, `Version ${number}`)}
      heading={process.name}
      headingId="process-heading"
    >
      <Version version={version}>
        {earlier && (
          <CurrentVersionLink
            number={currentNumber}
            link={(p) => (
              <Link to="/projects/$projectSlug/processes/$processSlug" params={params} {...p} />
            )}
          />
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
    </ProjectPage>
  );
}
