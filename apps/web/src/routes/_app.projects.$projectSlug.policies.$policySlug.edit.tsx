import { createFileRoute } from "@tanstack/react-router";
import { EditPolicy } from "@/components/policies/policy-editor";
import { policyLoader } from "@/components/policies/policy-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useDropRestore } from "@/components/version-editor";
import { useProject } from "@/lib/tables";
import { restoreSearch } from "@/lib/version-drafts";

export const Route = createFileRoute("/_app/projects/$projectSlug/policies/$policySlug/edit")({
  loader: policyLoader,
  validateSearch: restoreSearch,
  ...projectPageStates(useDefinitionCrumbs, "This policy does not exist"),
  component: function Page() {
    const { restore, asked } = Route.useSearch();
    useDropRestore(restore, Route.useNavigate());
    return (
      <EditPolicy
        project={useProject()}
        slug={Route.useParams().policySlug}
        restore={restore}
        replace={asked}
      />
    );
  },
});
