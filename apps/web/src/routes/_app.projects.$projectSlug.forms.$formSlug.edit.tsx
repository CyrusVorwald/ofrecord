import { createFileRoute } from "@tanstack/react-router";
import { EditForm } from "@/components/forms/form-editor";
import { formLoader } from "@/components/forms/form-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useDropRestore } from "@/components/version-editor";
import { useProject } from "@/lib/tables";
import { restoreSearch } from "@/lib/version-drafts";

/** A form's editor: its draft as field cards beside its preview, saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/forms/$formSlug/edit")({
  loader: formLoader,
  validateSearch: restoreSearch,
  ...projectPageStates(useDefinitionCrumbs, "This form does not exist"),
  component: function Page() {
    const { restore, asked } = Route.useSearch();
    useDropRestore(restore, Route.useNavigate());
    return (
      <EditForm
        project={useProject()}
        slug={Route.useParams().formSlug}
        restore={restore}
        replace={asked}
      />
    );
  },
});
