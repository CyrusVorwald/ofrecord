import { createFileRoute, notFound } from "@tanstack/react-router";
import { loadObject, useObject, useObjectCrumbs } from "@/components/objects/object-route";
import { RecordPage } from "@/components/records/record-page";
import { projectPageStates } from "@/components/shell/page-header";
import { asOfSearch, recordCases, recordOptions, useProject } from "@/lib/tables";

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
  loader: async ({ context: { queryClient, project }, params, deps, preload }) => {
    const object = await loadObject(queryClient, project.id, params.objectSlug);
    // The record and its cases read together, so the cases, which sit above People on a phone,
    // never push the page down once it shows (review N9, ST-3). A row hovered preloads the
    // record alone; its cases are read once it is opened (second review N7).
    const cases = preload
      ? undefined
      : queryClient
          .ensureInfiniteQueryData(
            recordCases.infiniteListOptions({ record_id: params.recordId, limit: 50 }),
          )
          // Its own failure shows in its section, as it did; the page is the record's.
          .catch(() => undefined);
    const found = await queryClient.ensureQueryData(recordOptions(params.recordId, deps.asOf));
    if (found.items[0]?.object_id !== object.id) throw notFound();
    await cases;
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
