import { createFileRoute } from "@tanstack/react-router";
import { EditProcess } from "@/components/process/editor";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useDropRestore } from "@/components/version-editor";
import { loadProcessPage } from "@/lib/processes";
import {
  attributeList,
  documentTypeList,
  formList,
  formVersionList,
  organizationSettingsOptions,
  policyList,
  roleList,
  useProject,
} from "@/lib/tables";
import { loadKeptDraft, restoreSearch } from "@/lib/version-drafts";

/** A process's editor: its draft, checked as it changes, and saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/edit")({
  loader: async ({ context: { queryClient, project, session }, params }) => {
    const [{ process }, , , , forms] = await Promise.all([
      loadProcessPage(queryClient, project.id, params.processSlug),
      queryClient.ensureQueryData(roleList),
      queryClient.ensureQueryData(policyList(project.id)),
      queryClient.ensureQueryData(documentTypeList),
      queryClient.ensureQueryData(formList(project.id)),
      // The Organization's default reminders, where a process's own start.
      queryClient.ensureQueryData(organizationSettingsOptions),
    ]);
    await Promise.all([
      queryClient.ensureQueryData(
        attributeList({ object_id: process.object_id, process_id: process.id }),
      ),
      // A check reads the fields of the form it is on, or of the intake form, whichever it is.
      ...forms.items.map((f) => queryClient.ensureQueryData(formVersionList(f.id))),
      // The reader's own draft, which the editor opens with (AU-11).
      loadKeptDraft(queryClient, session, "process", process),
    ]);
  },
  validateSearch: restoreSearch,
  ...projectPageStates(useDefinitionCrumbs, "This process does not exist"),
  component: function Page() {
    const { restore, asked } = Route.useSearch();
    useDropRestore(restore, Route.useNavigate());
    return (
      <EditProcess
        project={useProject()}
        slug={Route.useParams().processSlug}
        restore={restore}
        replace={asked}
      />
    );
  },
});
