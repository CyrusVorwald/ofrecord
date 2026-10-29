import { createFileRoute } from "@tanstack/react-router";
import { ImportList } from "@/components/imports/import-list";
import { ImportUpload } from "@/components/imports/import-upload";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-route";
import { ProjectPage, projectPageStates } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/**
 * Importing an object's records from a spreadsheet, its first step (wave 7, OR-7), with the past
 * imports under it and Undo while each may be (records-lists RL-6), as Klaviyo's imports and
 * Pipedrive's Import history sit beside the upload.
 */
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
        <div className="flex flex-col gap-8">
          <ImportUpload project={project} object={object} />
          <ImportList
            objectId={object.id}
            names={{ one: object.name, many: object.plural_name }}
            params={{ projectSlug: project.slug, objectSlug: object.slug }}
          />
        </div>
      </ProjectPage>
    );
  },
});
