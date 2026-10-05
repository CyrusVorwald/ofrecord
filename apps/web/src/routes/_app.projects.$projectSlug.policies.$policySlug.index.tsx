import { createFileRoute } from "@tanstack/react-router";
import { loadCitations, loadPolicyPage, PolicyPage } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

export const Route = createFileRoute("/_app/projects/$projectSlug/policies/$policySlug/")({
  loader: ({ context: { queryClient, project }, params }) =>
    Promise.all([
      loadPolicyPage(queryClient, project.id, params.policySlug),
      loadCitations(queryClient, project.id),
    ]),
  ...projectPageStates(useDefinitionCrumbs, "This policy does not exist"),
  component: function Page() {
    return <PolicyPage project={useProject()} slug={Route.useParams().policySlug} />;
  },
});
