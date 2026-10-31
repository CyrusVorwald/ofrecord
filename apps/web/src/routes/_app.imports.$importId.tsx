import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { Pending } from "@/components/error-message";
import { PageHeader } from "@/components/shell/page-header";
import { ApiError } from "@/lib/api";
import { importOptions } from "@/lib/imports";
import { useHeld } from "@/lib/pending";
import { objectList, projectList } from "@/lib/tables";

/**
 * An import by its id alone, where an `import_done` notice's email and Inbox row lead (records-lists
 * R2-S4): it opens the import's own page under its object, in its project, or for an
 * organization's object under the reader's first project, as the sidebar lists that object there.
 */
export const Route = createFileRoute("/_app/imports/$importId")({
  component: ImportByIdPage,
});

function ImportByIdPage() {
  const { importId } = Route.useParams();
  const job = useQuery(importOptions(importId));
  const projects = useQuery(projectList);
  const project = job.data
    ? (projects.data?.items.find((p) => p.id === job.data.project_id) ??
      projects.data?.items.find((p) => !p.archived_at))
    : undefined;
  const objects = useQuery({ ...objectList(project?.id ?? ""), enabled: !!project });
  const object = objects.data?.items.find((o) => o.id === job.data?.object_id);
  const error = job.error ?? projects.error ?? objects.error;
  const found = useHeld(project && object ? { project, object } : undefined);
  if (error instanceof ApiError && error.status === 404)
    return (
      <>
        <PageHeader crumbs={[{ label: "Import" }]} />
        <NotHere
          title="This import does not exist"
          description="It may have been discarded, or you may not read it."
        />
      </>
    );
  if (!found) return <Pending error={error} what="import" text />;
  return (
    <Navigate
      to="/projects/$projectSlug/objects/$objectSlug/imports/$importId"
      params={{ projectSlug: found.project.slug, objectSlug: found.object.slug, importId }}
      replace
    />
  );
}
