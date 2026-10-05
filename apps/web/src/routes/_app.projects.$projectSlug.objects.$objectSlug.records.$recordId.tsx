import { createFileRoute, notFound } from "@tanstack/react-router";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-page";
import { RecordPage } from "@/components/records/record-page";
import { projectPageStates } from "@/components/shell/page-header";
import { recordOptions } from "@/lib/tables";

/** An instant with its offset, as the API reads `as_of`. */
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** As of an instant, the record as it was then; an instant the API would refuse is now. */
const validateSearch = (search: Record<string, unknown>): { as_of?: string } =>
  typeof search.as_of === "string" &&
  instant.test(search.as_of) &&
  !Number.isNaN(Date.parse(search.as_of))
    ? { as_of: search.as_of }
    : {};

/** One record; one the reader cannot see, or of another object, reads as not found. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/objects/$objectSlug/records/$recordId",
)({
  validateSearch,
  loaderDeps: ({ search }) => ({ asOf: search.as_of }),
  loader: async ({ context: { queryClient, project }, params, deps }) => {
    const object = await loadObject(queryClient, project.id, params.objectSlug);
    const found = await queryClient.ensureQueryData(recordOptions(params.recordId, deps.asOf));
    if (found.items[0]?.object_id !== object.id) throw notFound();
  },
  ...projectPageStates(useObjectCrumbs, "This record does not exist"),
  component: function Page() {
    const { project } = Route.useRouteContext();
    const { objectSlug, recordId } = Route.useParams();
    const { as_of } = Route.useSearch();
    // Another instant is another page, so a form open at one never shows at the next.
    return (
      <RecordPage
        key={as_of ?? "now"}
        project={project}
        object={useObject(project, objectSlug)}
        recordId={recordId}
        asOf={as_of}
      />
    );
  },
});
