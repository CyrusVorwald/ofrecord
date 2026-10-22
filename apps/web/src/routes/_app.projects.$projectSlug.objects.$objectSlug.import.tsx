import { createFileRoute } from "@tanstack/react-router";
import { ImportUpload } from "@/components/imports/import-upload";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-page";
import { ProjectPage, projectPageStates } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/** Importing an object's records from a spreadsheet, its first step (wave 7, OR-7). */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/import")({
  loader: ({ context: { queryClient, project }, params }) =>
    loadObject(queryClient, project.id, params.objectSlug),
  ...projectPageStates(useObjectCrumbs, "This object does not exist"),
  component: function Page() {
    const project = useProject();
    const object = useObject(project, Route.useParams().objectSlug);
    return (
      <ProjectPage
        crumbs={[...useObjectCrumbs(project, object), { label: "Import" }]}
        heading={`Import ${object.plural_name.toLowerCase()}`}
        headingId="import-heading"
      >
        <ImportUpload project={project} object={object} />
      </ProjectPage>
    );
  },
});
