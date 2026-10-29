import { createFileRoute } from "@tanstack/react-router";
import { FormPage } from "@/components/forms/form-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { formLoader } from "@/lib/forms";
import { useProject } from "@/lib/tables";

/** A form by its slug: its current version read-only, with its preview and its versions. */
export const Route = createFileRoute("/_app/projects/$projectSlug/forms/$formSlug/")({
  loader: formLoader,
  ...projectPageStates(useDefinitionCrumbs, "This form does not exist"),
  component: function Page() {
    return <FormPage project={useProject()} slug={Route.useParams().formSlug} />;
  },
});
