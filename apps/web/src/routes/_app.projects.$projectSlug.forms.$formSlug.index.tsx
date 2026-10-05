import { createFileRoute } from "@tanstack/react-router";
import { FormPage, loadFormPage } from "@/components/forms/form-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useProject } from "@/lib/tables";

/** A form by its slug: its current version read-only, with its preview and its versions. */
export const Route = createFileRoute("/_app/projects/$projectSlug/forms/$formSlug/")({
  loader: ({ context: { queryClient, project }, params }) =>
    loadFormPage(queryClient, project.id, params.formSlug),
  ...projectPageStates(useDefinitionCrumbs, "This form does not exist"),
  component: function Page() {
    return <FormPage project={useProject()} slug={Route.useParams().formSlug} />;
  },
});
