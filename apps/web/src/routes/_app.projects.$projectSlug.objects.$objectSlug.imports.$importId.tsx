import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { ImportJobView } from "@/components/imports/import-job";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-route";
import { ProjectPage, projectPageStates } from "@/components/shell/page-header";
import { importOptions } from "@/lib/imports";
import { useProject } from "@/lib/tables";

/** One import of an object's records: its plan, or what it did (wave 7, OR-7). */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/objects/$objectSlug/imports/$importId",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const object = await loadObject(queryClient, project.id, params.objectSlug);
    const job = await queryClient.ensureQueryData(importOptions(params.importId));
    // An import of another object reads as not found, as a record of another does.
    if (job.object_id !== object.id) throw notFound();
  },
  ...projectPageStates(useObjectCrumbs, "This import does not exist"),
  component: function Page() {
    const project = useProject();
    const { objectSlug, importId } = Route.useParams();
    const object = useObject(project, objectSlug);
    const job = useSuspenseQuery(importOptions(importId)).data;
    return (
      <ProjectPage
        crumbs={[...useObjectCrumbs(project, object), { label: job.file_name }]}
        heading={job.file_name}
        headingId="import-heading"
      >
        <ImportJobView project={project} object={object} importId={importId} />
      </ProjectPage>
    );
  },
});
