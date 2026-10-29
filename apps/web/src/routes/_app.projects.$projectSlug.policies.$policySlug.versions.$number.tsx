import { createFileRoute } from "@tanstack/react-router";
import { PolicyVersionPage } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { loadPolicyPage } from "@/lib/policies";
import { useProject, versionOr404 } from "@/lib/tables";

export const Route = createFileRoute(
  "/_app/projects/$projectSlug/policies/$policySlug/versions/$number",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { versions } = await loadPolicyPage(queryClient, project.id, params.policySlug);
    versionOr404(versions, params.number);
  },
  ...projectPageStates(useDefinitionCrumbs, "This policy or version does not exist"),
  component: function Page() {
    const { policySlug, number } = Route.useParams();
    return <PolicyVersionPage project={useProject()} slug={policySlug} number={Number(number)} />;
  },
});
