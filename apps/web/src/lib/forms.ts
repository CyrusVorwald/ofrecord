/**
 * What a form's pages read before they show, kept out of the page's module so a route loader's
 * import never takes the page into every first load (quality web.md G-1).
 */
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { Session } from "./session";
import {
  attributeList,
  bySlugProjectFirst,
  formDetail,
  formList,
  formVersionList,
  type ProcessListItem,
  type Project,
  processList,
} from "./tables";
import { loadKeptDraft } from "./version-drafts";

/** The open processes that take the form in by its slug, whose objects its fields may save to. */
export const takersOf = (processes: ProcessListItem[], slug: string) =>
  processes.filter((p) => p.intake === slug && !p.archived_at);
/** The objects those processes save to, each once. */
export const objectsOf = (takers: ProcessListItem[]) => [
  ...new Set(takers.map((p) => p.object_id)),
];

/**
 * What a form's pages read, found by its slug among the Project's forms: its versions, and the
 * attributes of the objects its fields may save to. Not found for a slug no form has.
 */
export async function loadFormPage(queryClient: QueryClient, projectId: string, slug: string) {
  const [{ items }, processes] = await Promise.all([
    queryClient.ensureQueryData(formList(projectId)),
    queryClient.ensureQueryData(processList(projectId)),
  ]);
  const form = bySlugProjectFirst(items, slug);
  if (!form) throw notFound();
  const [versions] = await Promise.all([
    queryClient.ensureQueryData(formVersionList(form.id)),
    queryClient.ensureQueryData(formDetail(form.id)),
    ...objectsOf(takersOf(processes.items, slug)).map((id) =>
      queryClient.ensureQueryData(attributeList({ object_id: id })),
    ),
  ]);
  return { form, versions: versions.items };
}

/** A form's page's and its editor's loader: the form, and the reader's own draft of it. */
export const formLoader = ({
  context: { queryClient, project, session },
  params,
}: {
  context: { queryClient: QueryClient; project: Project; session: Session };
  params: { formSlug: string };
}) =>
  loadFormPage(queryClient, project.id, params.formSlug).then(({ form }) =>
    loadKeptDraft(queryClient, session, "form", form),
  );
