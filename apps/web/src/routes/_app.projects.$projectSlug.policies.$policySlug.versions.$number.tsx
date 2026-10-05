import { createFileRoute, notFound } from "@tanstack/react-router";
import { loadPolicyPage, PolicyVersionPage } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

export const Route = createFileRoute(
  "/_app/projects/$projectSlug/policies/$policySlug/versions/$number",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { versions } = await loadPolicyPage(queryClient, project.id, params.policySlug);
    if (!versions.some((v) => String(v.version_number) === params.number)) throw notFound();
  },
  ...projectPageStates(useDefinitionCrumbs, "This policy or version does not exist"),
  component: function Page() {
    const { policySlug, number } = Route.useParams();
    return <PolicyVersionPage project={useProject()} slug={policySlug} number={Number(number)} />;
  },
});
