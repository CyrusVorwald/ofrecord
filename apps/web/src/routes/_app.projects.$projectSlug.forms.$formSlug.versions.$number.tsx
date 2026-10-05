import { createFileRoute, notFound } from "@tanstack/react-router";
import { FormVersionPage, loadFormPage, useFormCrumbs } from "@/components/forms/form-page";
import { projectPageStates } from "@/components/shell/page-header";

/** One version of a form by its number, read-only; a number no version has is not found. */
export const Route = createFileRoute(
  "/_app/projects/$projectSlug/forms/$formSlug/versions/$number",
)({
  loader: async ({ context: { queryClient, project }, params }) => {
    const { versions } = await loadFormPage(queryClient, project.id, params.formSlug);
    if (!versions.some((v) => String(v.version_number) === params.number)) throw notFound();
  },
  ...projectPageStates(useFormCrumbs, "This version does not exist"),
  component: function Page() {
    const { formSlug, number } = Route.useParams();
    const { project } = Route.useRouteContext();
    return <FormVersionPage project={project} slug={formSlug} number={Number(number)} />;
  },
});
