import { cn } from "@ofrecord/ui/lib/utils";
import { type QueryClient, useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { ActorName } from "@/components/actor-name";
import type { Fact } from "@/components/facts";
import { ListGroup, ListRow } from "@/components/list-rows";
import { CitedBy } from "@/components/pages/cited-by";
import { Section } from "@/components/section";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { useEditEntry, useSaveRefusal } from "@/components/version-editor";
import { VersionSection, VersionsList } from "@/components/versions-list";
import { formatDate, utcDay } from "@/lib/format";
import { processOptions } from "@/lib/intake";
import { citingRequirements } from "@/lib/policies";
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

export async function loadCitations(queryClient: QueryClient, projectId: string) {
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
  ["From", formatDate(version.effective_from)],
  ...(version.effective_until ? [["Until", formatDate(version.effective_until)] as Fact] : []),
  ["Saved by", <ActorName key="by" id={version.saved_by_actor_id} />],
];

const PolicyVersionSection = ({ version: v }: { version: PolicyVersion }) => {
  const facts = versionFacts(v);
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
  const edit = useEditEntry({
    editable: useSaveRefusal(project, policy, "policy") === null,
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
      subtitle={policy.citation && <p className="text-muted-foreground">{policy.citation}</p>}
      actions={edit}
    >
      {version ? (
        <>
          <PolicyVersionSection version={version} />
          <CitedBy kind="policy_version" id={version.id} />
        </>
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
        />
      )}
      <CitingRequirements project={project} slug={policy.slug} />
    </ProjectPage>
  );
}

/**
 * "Cited in this project": each requirement of a current process version that cites the policy,
 * in the engine's sentence, with its process's name linking to the process.
 */
function CitingRequirements({ project, slug }: { project: Project; slug: string }) {
  const processes = citers(useSuspenseQuery(processList(project.id)).data.items);
  const reads = useSuspenseQueries({
    queries: processes.map((p) => processOptions(project.id, p.id)),
  });
  const cited = processes.flatMap((process, i) =>
    citingRequirements(reads[i]?.data.current_version ?? null, slug).map((r) => ({
      ...r,
      process,
    })),
  );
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

/** A version by its number, read-only, with the way to the one in force today when it is another. */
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
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb, `Version ${number}`)}
      heading={policy.name}
      headingId="policy-heading"
    >
      <PolicyVersionSection version={version} />
      <CitedBy kind="policy_version" id={version.id} />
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
