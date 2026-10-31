/**
 * What a process's pages read before they show, kept out of the page's module so a route loader's
 * import never takes the page into every first load (quality web.md G-1).
 */
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { Session } from "./session";
import { attributeList, objectList, type Project, processList, versionList } from "./tables";
import { loadKeptDraft } from "./version-drafts";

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
async function loadProcessAttributes(
  queryClient: QueryClient,
  projectId: string,
  processId: string,
) {
  await Promise.all([
    queryClient.ensureQueryData(attributeList({ process_id: processId })),
    queryClient.ensureQueryData(objectList(projectId)),
  ]);
}

/** What every tab of a process's page reads: the process and its versions, and its attributes. */
async function loadProcessTab(
  queryClient: QueryClient,
  session: Session,
  projectId: string,
  slug: string,
) {
  const { process } = await loadProcessPage(queryClient, projectId, slug);
  await Promise.all([
    loadProcessAttributes(queryClient, projectId, process.id),
    loadKeptDraft(queryClient, session, "process", process),
  ]);
}

/** A process tab's loader, as each of its route files names it: the process its address names. */
export const processTabLoader = ({
  context: { queryClient, project, session },
  params,
}: {
  context: { queryClient: QueryClient; project: Project; session: Session };
  params: { processSlug: string };
}) => loadProcessTab(queryClient, session, project.id, params.processSlug);
