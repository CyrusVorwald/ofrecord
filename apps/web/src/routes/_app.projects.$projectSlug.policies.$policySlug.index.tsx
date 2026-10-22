import { createFileRoute } from "@tanstack/react-router";
import { PolicyPage, policyLoader } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

export const Route = createFileRoute("/_app/projects/$projectSlug/policies/$policySlug/")({
  loader: policyLoader,
  ...projectPageStates(useDefinitionCrumbs, "This policy does not exist"),
  component: function Page() {
    return <PolicyPage project={useProject()} slug={Route.useParams().policySlug} />;
  },
});
