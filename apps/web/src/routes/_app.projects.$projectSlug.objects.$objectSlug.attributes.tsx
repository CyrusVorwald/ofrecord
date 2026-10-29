import { createFileRoute } from "@tanstack/react-router";
import { ObjectPage } from "@/components/objects/object-page";
import { objectLoader, objectStates } from "@/components/objects/object-route";
import { useProject } from "@/lib/tables";

/** An object's attributes, in the order they were made, edited in place by who may. */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/attributes")({
  loader: objectLoader,
  ...objectStates(),
  component: function Page() {
    const project = useProject();
    const { objectSlug } = Route.useParams();
    return <ObjectPage project={project} slug={objectSlug} tab="attributes" />;
  },
});
