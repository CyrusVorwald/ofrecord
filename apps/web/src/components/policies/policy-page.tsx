import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { cn } from "@ofrecord/ui/lib/utils";
import { type QueryClient, useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { ActorName } from "@/components/actor-name";
import { useDefinitionLifecycle, useEditFromVersion } from "@/components/definition-lifecycle";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import type { Fact } from "@/components/facts";
import { Select, selectOptions } from "@/components/fields";
import { ListGroup, ListRow } from "@/components/list-rows";
import { CitedBy } from "@/components/pages/cited-by";
import { Section } from "@/components/section";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { changedLines, TextDiff } from "@/components/text-diff";
import { OtherDrafts, useDefines, useEditEntry, useSaveRefusal } from "@/components/version-editor";
import {
  reasonFacts,
  restoredFacts,
  VersionSection,
  VersionsList,
} from "@/components/versions-list";
import { useCompareWith } from "@/lib/compare-with";
import { formatDate, formatDateTime, utcDay } from "@/lib/format";
import { processOptions } from "@/lib/intake";
import { citingRequirements } from "@/lib/policies";
import type { Session } from "@/lib/session";
import {
  bySlugProjectFirst,
  type PolicyRow,
  type PolicyVersion,
  type ProcessListItem,
  type Project,
  policyList,
  policyOptions,
  processList,
} from "@/lib/tables";
import { diffCounts, lineDiff } from "@/lib/text-diff";
import { loadKeptDraft } from "@/lib/version-drafts";
import { PolicyDecisions } from "./policy-decisions";

/** What a policy's pages read: the policy by its slug, with its versions; not found for none. */
export async function loadPolicyPage(queryClient: QueryClient, projectId: string, slug: string) {
  const policy = bySlugProjectFirst(
    (await queryClient.ensureQueryData(policyList(projectId))).items,
    slug,
  );
  if (!policy) throw notFound();
  return queryClient.ensureQueryData(policyOptions(policy.id, utcDay()));
}

const citers = (processes: ProcessListItem[]) =>
  processes.filter((p) => !p.archived_at && p.current_version_id);

/** A policy's page and its editor: the policy, and the requirements that cite it. */
export const policyLoader = ({
  context: { queryClient, project, session },
  params,
}: {
  context: { queryClient: QueryClient; project: Project; session: Session };
  params: { policySlug: string };
}) => loadPolicyWithCitations(queryClient, session, project.id, params.policySlug);

const loadPolicyWithCitations = (
  queryClient: QueryClient,
  session: Session,
  projectId: string,
  slug: string,
) =>
  Promise.all([
    loadPolicyPage(queryClient, projectId, slug).then(({ policy }) =>
      loadKeptDraft(queryClient, session, "policy", policy),
    ),
    loadCitations(queryClient, projectId),
  ]);

async function loadCitations(queryClient: QueryClient, projectId: string) {
  const { items } = await queryClient.ensureQueryData(processList(projectId));
  await Promise.all(
    citers(items).map((p) => queryClient.ensureQueryData(processOptions(projectId, p.id))),
  );
}

export function usePolicy(project: Project, slug: string) {
  const row = bySlugProjectFirst(
    useSuspenseQuery(policyList(project.id)).data.items,
    slug,
  ) as PolicyRow;
  const { policy, version, versions } = useSuspenseQuery(policyOptions(row.id, utcDay())).data;
  const params = { projectSlug: project.slug, policySlug: policy.slug };
  return {
    policy,
    version,
    // The latest to start first, then the latest saved, as a regulation reads over time.
    versions: [...versions].sort(
      (a, b) =>
        b.effective_from.localeCompare(a.effective_from) || b.version_number - a.version_number,
    ),
    params,
    crumb: {
      name: policy.name,
      link: <Link to="/projects/$projectSlug/policies/$policySlug" params={params} />,
    },
  };
}

const versionFacts = (version: PolicyVersion): Fact[] => [
  ...reasonFacts(version),
  ["From", formatDate(version.effective_from)],
  ...(version.effective_until ? [["Until", formatDate(version.effective_until)] as Fact] : []),
  ["Published", formatDateTime(version.created_at)],
  ["Published by", <ActorName key="by" id={version.saved_by_actor_id} />],
];

/**
 * What a version of the list changed (wave 7, authoring A26), as GitHub's revision list says it:
 * "2 lines added, 1 line removed", the diff under it on press, against the version numbered before it;
 * and "Replaced the same day by version 3" when a later version starts the same day.
 */
function VersionRowChanges({
  version,
  versions,
}: {
  version: PolicyVersion;
  versions: PolicyVersion[];
}) {
  const before = versions.find((v) => v.version_number === version.version_number - 1);
  const replaced = versions
    .filter(
      (v) =>
        v.version_number > version.version_number && v.effective_from === version.effective_from,
    )
    .sort((a, b) => a.version_number - b.version_number)[0];
  // Counted once per pair of texts, not on every render of the list (review S5); the diff itself
  // is drawn only while its row is open, as the closed panel holds nothing.
  const was = before?.text;
  const counts = useMemo(
    () => (was === undefined ? undefined : diffCounts(lineDiff(was, version.text))),
    [was, version.text],
  );
  return (
    <div className="flex flex-col gap-1">
      {replaced && (
        <p className="text-muted-foreground">
          Replaced the same day by version {replaced.version_number}.
        </p>
      )}
      {before && counts ? (
        <Collapsible className="flex flex-col gap-2">
          <DisclosureTrigger>{changedLines(counts) || "The text is unchanged"}</DisclosureTrigger>
          <CollapsibleContent>
            <TextDiff before={before.text} after={version.text} counted={false} />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <p className="text-xs text-muted-foreground">The first version.</p>
      )}
    </div>
  );
}

const PolicyVersionSection = ({
  version: v,
  versions,
}: {
  version: PolicyVersion;
  versions: PolicyVersion[];
}) => {
  const facts = [...versionFacts(v), ...restoredFacts(v, versions)];
  if (v.source_url)
    facts.push([
      "Source",
      <a key="source" href={v.source_url} target="_blank" rel="noreferrer" className={textLink}>
        {v.source_url}
      </a>,
    ]);
  return (
    <VersionSection number={v.version_number} facts={facts}>
      <p className="break-words whitespace-pre-wrap">{v.text}</p>
    </VersionSection>
  );
};

/**
 * A policy (docs/client-architecture.md, Policies), as a regulation's versions read over time: its
 * citation, the version in force today, every version with the one in force marked, and the
 * requirements of the project that cite it; New version for whoever may save one.
 */
export function PolicyPage({ project, slug }: { project: Project; slug: string }) {
  const navigate = useNavigate();
  const { policy, version, versions, params, crumb } = usePolicy(project, slug);
  const editable = useSaveRefusal(project, policy, "policy") === null;
  const lifecycle = useDefinitionLifecycle({
    kind: "policy",
    headingId: "policy-heading",
    row: policy,
    projectId: project.id,
    editable: useDefines(project, policy, "policy"),
  });
  const edit = useEditEntry({
    editable,
    kind: "policy",
    id: policy.id,
    group: "Policy",
    label: "New version",
    link: (p) => (
      <Link to="/projects/$projectSlug/policies/$policySlug/edit" params={params} {...p} />
    ),
    open: () => navigate({ to: "/projects/$projectSlug/policies/$policySlug/edit", params }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb)}
      heading={policy.name}
      headingId="policy-heading"
      headingEditor={lifecycle.heading}
      subtitle={
        <>
          {policy.citation && <p className="text-muted-foreground">{policy.citation}</p>}
          <OtherDrafts kind="policy" id={policy.id} enabled={editable} />
        </>
      }
      actions={
        <>
          {edit}
          {lifecycle.menu}
        </>
      }
    >
      {lifecycle.panel}
      {version ? (
        <PolicyVersionSection version={version} versions={versions} />
      ) : (
        <p className="text-muted-foreground">
          {versions.length ? "No version is in force today." : "No version yet."}
        </p>
      )}
      {versions.length > 0 && (
        <VersionsList
          level={2}
          versions={versions}
          currentId={version?.id ?? null}
          mark="In force"
          link={(v, p) => (
            <Link
              to="/projects/$projectSlug/policies/$policySlug/versions/$number"
              params={{ ...params, number: String(v.version_number) }}
              {...p}
            />
          )}
          facts={versionFacts}
          detail={(v) => <VersionRowChanges version={v} versions={versions} />}
        />
      )}
      {version && <PolicyDecisions project={project} versionId={version.id} />}
      <CitingRequirements project={project} slug={policy.slug} />
      {version && <CitedByWords versionId={version.id} />}
    </ProjectPage>
  );
}

/**
 * Each requirement of the project's open processes' current versions that cites the policy with
 * `slug`, with its process, read by `loadCitations`.
 */
export function useCitingRequirements(project: Project, slug: string) {
  const processes = citers(useSuspenseQuery(processList(project.id)).data.items);
  const reads = useSuspenseQueries({
    queries: processes.map((p) => processOptions(project.id, p.id)),
  });
  return processes.flatMap((process, i) =>
    citingRequirements(reads[i]?.data.current_version ?? null, slug).map((r) => ({
      ...r,
      process,
    })),
  );
}

/**
 * "Cited in this project": each requirement of a current process version that cites the policy,
 * in the engine's sentence, with its process's name linking to the process.
 */
function CitingRequirements({ project, slug }: { project: Project; slug: string }) {
  const cited = useCitingRequirements(project, slug);
  return (
    <Section title="Cited in this project">
      {cited.length ? (
        <ListGroup name="Cited in this project" layout="plain">
          {cited.map(({ id, sentence, process }) => (
            <ListRow
              layout="plain"
              key={`${process.id}-${id}`}
              render={<li />}
              className="items-start max-md:flex-col max-md:gap-1"
            >
              <p className="min-w-0 flex-1">{sentence}</p>
              <Link
                to="/projects/$projectSlug/processes/$processSlug"
                params={{ projectSlug: project.slug, processSlug: process.slug }}
                className="text-muted-foreground underline-offset-4 hover:underline max-md:py-3"
              >
                {process.name}
              </Link>
            </ListRow>
          ))}
        </ListGroup>
      ) : (
        <p className="text-muted-foreground">No requirement in this project cites it.</p>
      )}
    </Section>
  );
}

/** Where pages and comments cite the version, once anything does (AU-9). */
const CitedByWords = ({ versionId }: { versionId: string }) => (
  <CitedBy kind="policy_version" id={versionId} title="Cited in pages and comments" quietWhenNone />
);

/**
 * What a version changed in the text of the one numbered before it, line by line (AU-9), or of any
 * other version chosen in "Compare with" (AU-3), the older one's lines first.
 */
function VersionChanges({
  version,
  versions,
}: {
  version: PolicyVersion;
  versions: PolicyVersion[];
}) {
  const { others, other, choose, older, newer } = useCompareWith(
    versions,
    version,
    versions.find((v) => v.version_number === version.version_number - 1),
  );
  return (
    <Section
      title={
        !(older && newer)
          ? "Changes"
          : older.version_number === newer.version_number - 1 && newer.id === version.id
            ? `Changes from version ${older.version_number}`
            : `Changes from version ${older.version_number} to version ${newer.version_number}`
      }
    >
      {others.length > 0 && (
        <Select
          id="compare-with"
          label="Compare with"
          className="max-w-60"
          value={other?.id ?? ""}
          onChange={(id) => choose(id || undefined)}
        >
          {!other && <NativeSelectOption value="">Choose a version</NativeSelectOption>}
          {selectOptions(
            others.map((v): [string, string] => [v.id, `Version ${v.version_number}`]),
          )}
        </Select>
      )}
      {older && newer ? (
        <TextDiff before={older.text} after={newer.text} />
      ) : (
        <p className="text-muted-foreground">The first version.</p>
      )}
    </Section>
  );
}

/**
 * A version by its number, read-only, with what it changed from the version before it, the
 * decisions made under it, and the way to the one in force today when it is another.
 */
export function PolicyVersionPage({
  project,
  slug,
  number,
}: {
  project: Project;
  slug: string;
  number: number;
}) {
  const { policy, version: inForce, versions, params, crumb } = usePolicy(project, slug);
  const version = versions.find((v) => v.version_number === number) as PolicyVersion;
  const navigate = useNavigate();
  const editable = useSaveRefusal(project, policy, "policy") === null;
  const restore = useEditFromVersion({
    kind: "policy",
    id: policy.id,
    number,
    editable: editable && version.id !== policy.current_version_id,
    open: (search) =>
      void navigate({ to: "/projects/$projectSlug/policies/$policySlug/edit", params, search }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb, `Version ${number}`)}
      heading={policy.name}
      headingId="policy-heading"
      actions={restore.action}
    >
      {restore.confirm}
      <PolicyVersionSection version={version} versions={versions} />
      <VersionChanges version={version} versions={versions} />
      <PolicyDecisions project={project} versionId={version.id} />
      <CitedByWords versionId={version.id} />
      {inForce && inForce.id !== version.id && (
        <Link
          to="/projects/$projectSlug/policies/$policySlug"
          params={params}
          className={cn(textLink, "self-start")}
        >
          In force today: version {inForce.version_number}
        </Link>
      )}
    </ProjectPage>
  );
}
