import { createFileRoute } from "@tanstack/react-router";
import { FormPage } from "@/components/forms/form-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { formLoader } from "@/lib/forms";
import { useProject } from "@/lib/tables";

/** A form's Versions tab (authoring A25): every version, newest first, with what each changed. */
export const Route = createFileRoute("/_app/projects/$projectSlug/forms/$formSlug/versions/")({
  loader: formLoader,
  ...projectPageStates(useDefinitionCrumbs, "This form does not exist"),
  component: function Page() {
    return <FormPage project={useProject()} slug={Route.useParams().formSlug} tab="versions" />;
  },
});
