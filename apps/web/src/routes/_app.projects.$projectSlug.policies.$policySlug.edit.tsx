import { createFileRoute } from "@tanstack/react-router";
import { EditPolicy } from "@/components/policies/policy-editor";
import { loadPolicyPage } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

export const Route = createFileRoute("/_app/projects/$projectSlug/policies/$policySlug/edit")({
  loader: ({ context: { queryClient, project }, params }) =>
    loadPolicyPage(queryClient, project.id, params.policySlug),
  ...projectPageStates(useDefinitionCrumbs, "This policy does not exist"),
  component: function Page() {
    return <EditPolicy project={useProject()} slug={Route.useParams().policySlug} />;
  },
});
