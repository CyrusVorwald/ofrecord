import { createFileRoute, redirect } from "@tanstack/react-router";
import { DraftPage } from "@/components/drafts/draft-page";
import { RouteLoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { draftLink, draftOptions } from "@/lib/act-drafts";

/**
 * One of the reader's Drafts, the page an outside client's or the assistant's link opens (ADR 0013,
 * sections 4 and 5): the act prefilled, which the reader sends from here or discards. A decision
 * still to send opens in its case's own decision panel instead, prefilled, with the conditions and
 * the evidence above it (P-A4), as Linear opens a draft in the issue's own composer.
 */
export const Route = createFileRoute("/_app/drafts/$draftId")({
  loader: async ({ context: { queryClient }, params }) => {
    const draft = await queryClient.ensureQueryData(draftOptions(params.draftId));
    const link = draftLink(draft);
    if (link.to !== "/drafts/$draftId" && (draft.status === "open" || draft.status === "stale"))
      throw redirect({ ...link, replace: true });
    return draft;
  },
  pendingComponent: () => (
    <>
      <PageHeader crumbs={[{ label: "Draft" }]} />
      <PageLoading />
    </>
  ),
  errorComponent: ({ error }) => (
    <>
      <PageHeader crumbs={[{ label: "Draft" }]} />
      <RouteLoadError what="This draft" error={error} />
    </>
  ),
  component: DraftRoute,
});

function DraftRoute() {
  const { draftId } = Route.useParams();
  return <DraftPage draftId={draftId} />;
}
