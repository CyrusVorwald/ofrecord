import { createFileRoute } from "@tanstack/react-router";
import { EditForm } from "@/components/forms/form-editor";
import { loadFormPage } from "@/components/forms/form-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/** A form's editor: its draft as field cards beside its preview, saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/forms/$formSlug/edit")({
  loader: ({ context: { queryClient, project }, params }) =>
    loadFormPage(queryClient, project.id, params.formSlug),
  ...projectPageStates(useDefinitionCrumbs, "This form does not exist"),
  component: function Page() {
    return <EditForm project={useProject()} slug={Route.useParams().formSlug} />;
  },
});
