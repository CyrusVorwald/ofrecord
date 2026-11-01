import { ScrollStrip } from "@ofrecord/ui/components/scroll-strip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useDefinitionLifecycle, useEditFromVersion } from "@/components/definition-lifecycle";
import type { Fact } from "@/components/facts";
import { AttributeList } from "@/components/objects/attribute-list";
import { Section } from "@/components/section";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { tabLink, textLink } from "@/components/tab-link";
import { OtherDrafts, useDefines, useEditEntry, useSaveRefusal } from "@/components/version-editor";
import {
  CurrentVersionLink,
  savedFacts,
  VersionSection,
  VersionsList,
} from "@/components/versions-list";
import { PinnedViews } from "@/components/views/pinned-views";
import { everyCheck } from "@/lib/check-draft";
import { focusShown } from "@/lib/focus";
import { mayRun, useSession } from "@/lib/session";
import {
  type ProcessListItem,
  type ProcessVersion,
  type Project,
  processList,
  versionList,
} from "@/lib/tables";
import { CompareVersions, processComparison } from "./compare-versions";
import { DecisionMeasures } from "./decision-measures";
import { DefinitionView, Group } from "./definition-view";
import { CheckAccuracy, ProcessHealth } from "./figures";
import { useSentenceLinks } from "./name-links";
import { OpenCases } from "./open-cases";
import { Changes, ProcessReport } from "./report";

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
function Version({
  project,
  version,
  children,
}: {
  project: Project;
  version: ProcessVersion;
  children: ReactNode;
}) {
  const links = useSentenceLinks(project);
  return (
    <VersionSection number={version.version_number} facts={versionFacts(version)}>
      <Section title="What changed" level={3}>
        <VersionChanges version={version} />
      </Section>
      {children}
      <ProcessReport report={version.verification_report} headingLevel={3} />
      <DefinitionView definition={version.definition} sentences={version.sentences} links={links} />
    </VersionSection>
  );
}

/** What a version changed, a sentence each, or "No changes". */
const VersionChanges = ({ version }: { version: ProcessVersion }) =>
  version.changes.length ? <Changes changes={version.changes} /> : <p>No changes</p>;

/**
 * The process page's tabs, each a route as an object's Records and Attributes are: the process
 * itself first, as Attio opens a workflow on its editor.
 */
const processTabs = ["process", "cases", "health", "versions"] as const;
type ProcessTab = (typeof processTabs)[number];
const tabNames: Record<ProcessTab, string> = {
  process: "Process",
  cases: "Cases",
  health: "Health",
  versions: "Versions",
};

/** A tab's link, in the row under the page's name. */
function TabLink({
  tab,
  params,
  current,
}: {
  tab: ProcessTab;
  params: ProcessParams;
  current: boolean;
}) {
  const props = {
    params,
    "aria-current": current ? ("page" as const) : undefined,
    // Only the tab it names is current: the Process tab's address begins every other tab's, which
    // TanStack would mark current too, two tabs selected at once (clarity critique, lists).
    activeOptions: { exact: true },
    activeProps: { "aria-current": current ? ("page" as const) : undefined },
    className: `${tabLink} shrink-0`,
    children: tabNames[tab],
  };
  if (tab === "cases")
    return <Link to="/projects/$projectSlug/processes/$processSlug/cases" {...props} />;
  if (tab === "health")
    return <Link to="/projects/$projectSlug/processes/$processSlug/health" {...props} />;
  if (tab === "versions")
    return <Link to="/projects/$projectSlug/processes/$processSlug/versions" {...props} />;
  return <Link to="/projects/$projectSlug/processes/$processSlug" {...props} />;
}

type ProcessParams = { projectSlug: string; processSlug: string };

/**
 * A process (docs/client/process-editor.md, The process editor; wave 7, AU-6), as Attio splits a
 * workflow from its runs: one row of tabs under its name, each its own address. Process, the
 * default, is the current version read-only, its description, stages and requirements, milestones,
 * report by level, and the process's attributes; Cases, its open cases and the Views pinned on it;
 * Health, to a reader who may read it, how decisions are going, its checks' figures, and its health;
 * Versions, every version newest first with what each changed. The header keeps Edit and the count
 * of open cases, a link to them.
 */
export function ProcessPage({
  project,
  slug,
  tab = "process",
}: {
  project: Project;
  slug: string;
  tab?: ProcessTab;
}) {
  const session = useSession();
  const { process, versions, params, crumb } = useProcess(project, slug);
  const current = versions.find((v) => v.id === process.current_version_id);
  const editable = useSaveRefusal(project, process, "process") === null;
  const navigate = useNavigate();
  const lifecycle = useDefinitionLifecycle({
    kind: "process",
    headingId: "process-heading",
    row: process,
    projectId: project.id,
    editable: useDefines(project, process, "process"),
    duplicated: async (processSlug) => {
      await navigate({
        to: "/projects/$projectSlug/processes/$processSlug",
        params: { projectSlug: project.slug, processSlug },
      });
      focusShown(document.getElementById("process-heading"));
    },
  });
  const health = mayRun(session, "get-process-health", project.id);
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
  const crumbs = useDefinitionCrumbs(project, crumb);
  // Health is a reader's who may read it; its address takes anyone else to the process.
  if (tab === "health" && !health)
    return <Navigate to="/projects/$projectSlug/processes/$processSlug" params={params} replace />;
  const shown: ProcessTab = tab;
  return (
    <ProjectPage
      crumbs={crumbs}
      heading={process.name}
      headingId="process-heading"
      headingEditor={lifecycle.heading}
      subtitle={<OtherDrafts kind="process" id={process.id} enabled={editable} />}
      actions={
        // Closer on a phone, as the editor's are, so the count, Continue, and More fit 390 px.
        <div className="flex items-center gap-2 max-md:gap-1">
          <Link
            to="/projects/$projectSlug/cases"
            params={{ projectSlug: project.slug }}
            search={{ process_id: process.id }}
            className={cn(textLink, "text-sm whitespace-nowrap")}
          >
            {process.open_cases === 1 ? "1 open case" : `${process.open_cases} open cases`}
          </Link>
          {edit}
          {lifecycle.menu}
        </div>
      }
    >
      {lifecycle.panel}
      <ScrollStrip
        render={<nav aria-label="Process" />}
        className="-mt-2 items-center gap-4 border-b"
      >
        {processTabs
          .filter((t) => t !== "health" || health)
          .map((t) => (
            <TabLink key={t} tab={t} params={params} current={t === shown} />
          ))}
      </ScrollStrip>
      {shown === "process" && (
        <ProcessTabContent project={project} process={process} current={current} />
      )}
      {shown === "cases" && <PinnedViews project={project} page={{ process_id: process.id }} />}
      {shown === "health" && (
        <>
          <DecisionMeasures
            projectId={project.id}
            projectSlug={project.slug}
            processId={process.id}
          />
          {current &&
            everyCheck(current.definition).length > 0 &&
            mayRun(session, "get-check-accuracy", project.id) && (
              <CheckAccuracy projectId={project.id} processId={process.id} />
            )}
          <ProcessHealth projectId={project.id} processId={process.id} projectSlug={project.slug} />
        </>
      )}
      {shown === "versions" && <ProcessVersions project={project} slug={slug} />}
    </ProjectPage>
  );
}

/**
 * What is in use (authoring A30), as Zapier says which version is on: "Version 2 is in use for
 * new cases", then the open cases still on earlier versions, each a count of its version.
 */
function InUse({
  project,
  process,
  current,
}: {
  project: Project;
  process: ProcessListItem;
  current: ProcessVersion;
}) {
  const versions = useSuspenseQuery(versionList(project.id, process.id)).data.items;
  const earlier = versions.filter((v) => v.id !== current.id && v.open_cases > 0);
  const cases = (n: number) => (n === 1 ? "1 open case" : `${n} open cases`);
  // An archived process starts no case, so no version is in use for new ones: only the open cases
  // still running on each, as its status line says they run on (clarity critique, authoring).
  if (process.archived_at) {
    const open = versions.filter((v) => v.open_cases > 0);
    return open.length ? (
      <p>{`${open.map((v) => `${cases(v.open_cases)} on version ${v.version_number}`).join(", ")}.`}</p>
    ) : null;
  }
  return (
    <p>
      Version {current.version_number} is in use for new cases
      {earlier.length
        ? `; ${earlier.map((v) => `${cases(v.open_cases)} on version ${v.version_number}`).join(", ")}.`
        : "."}
    </p>
  );
}

/**
 * The Process tab: the current version read-only, its facts, description, report by level, and
 * definition, then the process's own attributes.
 */
function ProcessTabContent({
  project,
  process,
  current,
}: {
  project: Project;
  process: ProcessListItem;
  current: ProcessVersion | undefined;
}) {
  const session = useSession();
  const links = useSentenceLinks(project);
  return (
    <>
      {current ? (
        <VersionSection number={current.version_number} facts={savedFacts(current)}>
          <InUse project={project} process={process} current={current} />
          {current.definition.description && (
            <p className="text-pretty whitespace-pre-wrap">{current.definition.description}</p>
          )}
          <DefinitionView
            definition={current.definition}
            sentences={current.sentences}
            links={links}
          />
          <ProcessReport report={current.verification_report} headingLevel={3} />
        </VersionSection>
      ) : (
        <p className="text-muted-foreground">No version yet.</p>
      )}
      <Group
        level={2}
        title="Attributes"
        sentence="The process's own facts, beside those of its object, which a step may test."
      >
        <AttributeList
          owner={{ process_id: process.id }}
          projectId={project.id}
          editable={!project.archived_at && mayRun(session, "create-attribute", project.id)}
        />
      </Group>
    </>
  );
}

/** The Versions tab: every version newest first, each with what it changed, an earlier one's open cases a link to move them. */
function ProcessVersions({ project, slug }: { project: Project; slug: string }) {
  const { process, versions, params } = useProcess(project, slug);
  const migrates = useMigrates(project);
  if (!versions.length) return <p className="text-muted-foreground">No version yet.</p>;
  return (
    <VersionsList
      level={2}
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
          migrates && v.id !== process.current_version_id && v.open_cases > 0 ? (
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
      detail={(v) => <VersionChanges version={v} />}
    />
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
  const navigate = useNavigate();
  const editable = useSaveRefusal(project, process, "process") === null;
  const restore = useEditFromVersion({
    kind: "process",
    id: process.id,
    number,
    editable: earlier && editable,
    open: (search) =>
      void navigate({ to: "/projects/$projectSlug/processes/$processSlug/edit", params, search }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb, `Version ${number}`)}
      heading={process.name}
      headingId="process-heading"
      actions={restore.action}
    >
      {restore.confirm}
      <Version project={project} version={version}>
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
        {versions.length > 1 && (
          <CompareVersions
            comparison={processComparison(project.id, process.id)}
            version={version}
            versions={versions}
            currentId={currentId}
          />
        )}
      </Version>
    </ProjectPage>
  );
}
