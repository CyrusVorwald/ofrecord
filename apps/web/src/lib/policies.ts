import type { DefinitionSentences, ProcessDefinition } from "@ofrecord/schemas";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { utcDay } from "./format";
import { processOptions } from "./intake";
import type { Session } from "./session";
import {
  bySlugProjectFirst,
  type ProcessListItem,
  type Project,
  policyList,
  policyOptions,
  processList,
} from "./tables";
import { loadKeptDraft } from "./version-drafts";

/**
 * The requirements of a process's version that cite the policy with `slug`, in the definition's
 * order, each by its id and name, in the engine's sentence as the version saved it, else its name.
 */
export const citingRequirements = (
  version: { definition: ProcessDefinition; sentences: DefinitionSentences } | null,
  slug: string,
): { id: string; name: string; sentence: string }[] =>
  (version?.definition.requirements ?? [])
    .filter((r) => r.cites?.includes(slug))
    .map((r) => ({
      id: r.id,
      name: r.name,
      sentence: version?.sentences.requirements[r.id] ?? r.name,
    }));

/**
 * The policies a step may cite, the project's own first under their heading, then the
 * organization's, as most of an organization's are regulations that apply everywhere (A28); an
 * organization's whose slug the project's own takes is left out, as citation resolves it.
 */
export const citeOptions = (
  policies: { slug: string; name: string; project_id: string | null }[],
): { value: string; label: string; group: string }[] => {
  const own = policies.filter((p) => p.project_id !== null);
  const shadowed = new Set(own.map((p) => p.slug));
  return [
    ...own.map((p) => ({ value: p.slug, label: p.name, group: "This project's policies" })),
    ...policies
      .filter((p) => p.project_id === null && !shadowed.has(p.slug))
      .map((p) => ({ value: p.slug, label: p.name, group: "Organization policies" })),
  ];
};

/** What a policy's pages read: the policy by its slug, with its versions; not found for none. */
export async function loadPolicyPage(queryClient: QueryClient, projectId: string, slug: string) {
  const policy = bySlugProjectFirst(
    (await queryClient.ensureQueryData(policyList(projectId))).items,
    slug,
  );
  if (!policy) throw notFound();
  return queryClient.ensureQueryData(policyOptions(policy.id, utcDay()));
}

/** The processes whose current versions may cite a policy: those in use. */
export const citers = (processes: ProcessListItem[]) =>
  processes.filter((p) => !p.archived_at && p.current_version_id);

/** A policy's page and its editor: the policy, and the requirements that cite it. */
export const policyLoader = ({
  context: { queryClient, project, session },
  params,
}: {
  context: { queryClient: QueryClient; project: Project; session: Session };
  params: { policySlug: string };
}) => loadPolicyWithCitations(queryClient, session, project.id, params.policySlug);

/** A policy with its kept draft, and what cites it. */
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

/** The current definitions of the processes that may cite a policy, which its page names. */
async function loadCitations(queryClient: QueryClient, projectId: string) {
  const { items } = await queryClient.ensureQueryData(processList(projectId));
  await Promise.all(
    citers(items).map((p) => queryClient.ensureQueryData(processOptions(projectId, p.id))),
  );
}
