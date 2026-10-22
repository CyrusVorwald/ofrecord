import { createFileRoute, notFound } from "@tanstack/react-router";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-page";
import { RecordPage } from "@/components/records/record-page";
import { projectPageStates } from "@/components/shell/page-header";
import { asOfSearch, recordOptions, useProject } from "@/lib/tables";

/** As of an instant, and `invite`, which opens a Party's invite form (2). */
const recordSearch = (
  search: Record<string, unknown>,
): { as_of?: string | undefined; invite?: true | undefined } => ({
  ...asOfSearch(search),
  invite: search.invite === true || search.invite === "" ? true : undefined,
});

/** One record; one the reader cannot see, or of another object, reads as not found. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/objects/$objectSlug/records/$recordId",
)({
  validateSearch: recordSearch,
  loaderDeps: ({ search }) => ({ asOf: search.as_of }),
  loader: async ({ context: { queryClient, project }, params, deps }) => {
    const object = await loadObject(queryClient, project.id, params.objectSlug);
    const found = await queryClient.ensureQueryData(recordOptions(params.recordId, deps.asOf));
    if (found.items[0]?.object_id !== object.id) throw notFound();
  },
  ...projectPageStates(useObjectCrumbs, "This record does not exist"),
  component: function Page() {
    const project = useProject();
    const { objectSlug, recordId } = Route.useParams();
    const { as_of, invite } = Route.useSearch();
    // Another record or instant is another page, so a form open at one never shows at the next,
    // as Next record steps from one to the next (OR-8).
    return (
      <RecordPage
        key={`${recordId}:${as_of ?? "now"}`}
        project={project}
        object={useObject(project, objectSlug)}
        recordId={recordId}
        asOf={as_of}
        invite={invite === true}
      />
    );
  },
});
