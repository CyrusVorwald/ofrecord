import { createFileRoute } from "@tanstack/react-router";
import { ObjectPage } from "@/components/objects/object-page";
import { loadObject, useObjectCrumbs } from "@/components/objects/object-route";
import { projectPageStates } from "@/components/shell/page-header";
import { validateObjectSearch } from "@/lib/record-address";
import { useProject } from "@/lib/tables";

/**
 * An object's records, page by page, with New record for who may: the View, search and filter in
 * the address (records-lists E-8), the View's Views read first when it names one.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/objects/$objectSlug/")({
  validateSearch: validateObjectSearch,
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: ({ context: { queryClient, project }, params, deps }) =>
    loadObject(queryClient, project.id, params.objectSlug, deps.view),
  ...projectPageStates(useObjectCrumbs, "This object does not exist"),
  component: function Page() {
    const project = useProject();
    const { objectSlug } = Route.useParams();
    return <ObjectPage project={project} slug={objectSlug} tab="records" />;
  },
});
