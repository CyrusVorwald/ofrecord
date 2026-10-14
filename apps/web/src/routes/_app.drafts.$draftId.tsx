import { createFileRoute } from "@tanstack/react-router";
import { DraftPage } from "@/components/drafts/draft-page";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { draftOptions } from "@/lib/act-drafts";

/**
 * One of the reader's Drafts, the page an outside client's or the assistant's link opens (ADR 0013,
 * sections 4 and 5): the act prefilled, which the reader sends from here or discards.
 */
export const Route = createFileRoute("/_app/drafts/$draftId")({
  loader: ({ context: { queryClient }, params }) =>
    queryClient.ensureQueryData(draftOptions(params.draftId)),
  pendingComponent: () => (
    <>
      <PageHeader crumbs={[{ label: "Draft" }]} />
      <PageLoading />
    </>
  ),
  errorComponent: ({ error }) => (
    <>
      <PageHeader crumbs={[{ label: "Draft" }]} />
      <LoadError what="This draft" error={error} />
    </>
  ),
  component: DraftRoute,
});

function DraftRoute() {
  const { draftId } = Route.useParams();
  return <DraftPage draftId={draftId} />;
}
