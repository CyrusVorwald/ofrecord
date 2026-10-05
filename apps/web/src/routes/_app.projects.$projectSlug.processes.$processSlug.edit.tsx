import { createFileRoute } from "@tanstack/react-router";
import { EditProcess } from "@/components/process/editor";
import { loadProcessPage } from "@/components/process/process-page";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import {
  attributeList,
  documentTypeList,
  formList,
  policyList,
  roleList,
  useProject,
} from "@/lib/tables";

/** A process's editor: its draft, checked as it changes, and saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/edit")({
  loader: async ({ context: { queryClient, project }, params }) => {
    const [{ process }] = await Promise.all([
      loadProcessPage(queryClient, project.id, params.processSlug),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(policyList(project.id)),
      queryClient.ensureQueryData(documentTypeList),
      queryClient.ensureQueryData(formList(project.id)),
    ]);
    await queryClient.ensureQueryData(
      attributeList({ object_id: process.object_id, process_id: process.id }),
    );
  },
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    return <EditProcess project={useProject()} slug={Route.useParams().processSlug} />;
  },
});
