import { createFileRoute } from "@tanstack/react-router";
import { ImportList } from "@/components/imports/import-list";
import { ObjectTabs } from "@/components/objects/object-page";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-route";
import { ProjectPage, projectPageStates } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/** An object's imports, newest first, with Undo while each may be (records-lists RL-6). */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/imports/")({
  loader: ({ context: { queryClient, project }, params }) =>
    loadObject(queryClient, project.id, params.objectSlug),
  ...projectPageStates(useObjectCrumbs, "This object does not exist"),
  component: function Page() {
    const project = useProject();
    const object = useObject(project, Route.useParams().objectSlug);
    const params = { projectSlug: project.slug, objectSlug: object.slug };
    return (
      <ProjectPage
        crumbs={[...useObjectCrumbs(project, object), { label: "Imports" }]}
        heading={object.plural_name}
        headingId="object-heading"
      >
        <ObjectTabs object={object} params={params} />
        <ImportList
          objectId={object.id}
          names={{ one: object.name, many: object.plural_name }}
          params={params}
          heading="sr-only"
        />
      </ProjectPage>
    );
  },
});
