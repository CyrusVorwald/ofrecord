import { createFileRoute } from "@tanstack/react-router";
import { EditProcess } from "@/components/process/editor";
import { loadProcessPage, ProcessPlaceholder } from "@/components/process/process-page";
import { documentTypeList, formList, policyList, roleList } from "@/lib/tables";

/** A process's editor: its draft, checked as it changes, and saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/edit")({
  loader: async ({ context: { queryClient, project }, params }) => {
    await Promise.all([
      loadProcessPage(queryClient, project.id, params.processSlug),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(policyList(project.id)),
      queryClient.ensureQueryData(documentTypeList),
      queryClient.ensureQueryData(formList(project.id)),
    ]);
  },
  pendingComponent: () => <ProcessPlaceholder project={Route.useRouteContext().project} />,
  notFoundComponent: () => (
    <ProcessPlaceholder
      project={Route.useRouteContext().project}
      missing="This process does not exist"
    />
  ),
  component: function Page() {
    return (
      <EditProcess project={Route.useRouteContext().project} slug={Route.useParams().processSlug} />
    );
  },
});
