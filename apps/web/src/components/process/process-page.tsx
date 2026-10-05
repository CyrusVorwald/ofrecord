import { buttonVariants } from "@ofrecord/ui/components/button";
import { Item } from "@ofrecord/ui/components/item";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { ActorName } from "@/components/actor-name";
import { type Fact, Facts } from "@/components/facts";
import { AttributeList } from "@/components/objects/attribute-list";
import { Section } from "@/components/section";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { ProjectPage, useProjectCrumbs } from "@/components/shell/page-header";
import { focusShown } from "@/lib/focus";
import { formatDateTime } from "@/lib/format";
import { hasDraft } from "@/lib/process-drafts";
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
import { DefinitionView, Group } from "./definition-view";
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
  return { process, versions, params: { projectSlug: project.slug, processSlug: process.slug } };
}

/** Where a process's page sits: under its project, then the process, then `last` when given. */
export const useProcessCrumbs = (project: Project, process?: ProcessListItem, last?: string) =>
  useProjectCrumbs(project, [
    ...(process
      ? [
          {
            label: process.name,
            link: (
              <Link
                to="/projects/$projectSlug/processes/$processSlug"
                params={{ projectSlug: project.slug, processSlug: process.slug }}
              />
            ),
          },
        ]
      : []),
    ...(last ? [{ label: last }] : []),
  ]);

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
    <ProjectPage
      crumbs={useProcessCrumbs(project, process)}
      heading={process.name}
      headingId="process-heading"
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
  const { process, versions, params } = useProcess(project, slug);
  const version = versions.find((v) => v.version_number === number) as ProcessVersion;
  const { current_version_id: currentId, current_version_number: currentNumber } = process;
  const earlier = version.id !== currentId;
  const migrates = useMigrates(project);
  return (
    <ProjectPage
      crumbs={useProcessCrumbs(project, process, `Version ${number}`)}
      heading={process.name}
      headingId="process-heading"
    >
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
    </ProjectPage>
  );
}
