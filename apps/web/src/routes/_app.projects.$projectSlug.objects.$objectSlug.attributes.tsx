import { createFileRoute, notFound } from "@tanstack/react-router";
import { ObjectPage, useObjectCrumbs } from "@/components/objects/object-page";
import { projectPageStates } from "@/components/shell/page-header";
import { attributeList, objectList } from "@/lib/tables";

/** An object's attributes, in the order they were made, edited in place by who may. */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/attributes")({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { items } = await queryClient.ensureQueryData(objectList(project.id));
    const object = items.find((o) => o.slug === params.objectSlug);
    if (!object) throw notFound();
    await queryClient.ensureQueryData(attributeList({ object_id: object.id }));
  },
  ...projectPageStates(useObjectCrumbs, "This object does not exist"),
  component: function Page() {
    return (
      <ObjectPage project={Route.useRouteContext().project} slug={Route.useParams().objectSlug} />
    );
  },
});
