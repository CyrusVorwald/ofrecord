import { createFileRoute } from "@tanstack/react-router";
import { EditProcess } from "@/components/process/editor";
import { projectPageStates, useDefinitionCrumbs } from "@/components/shell/page-header";
import { useDropRestore } from "@/components/version-editor";
import { formsOpenedWith, loadProcessPage } from "@/lib/processes";
import {
  attributeList,
  documentTypeList,
  formDetail,
  formList,
  organizationSettingsOptions,
  policyList,
  roleList,
  useProject,
} from "@/lib/tables";
import { loadKeptDraft, restoreSearch, VERSION_PLACE } from "@/lib/version-drafts";

/** A process's editor: its draft, checked as it changes, and saved as its next version. */
export const Route = createFileRoute("/_app/projects/$projectSlug/processes/$processSlug/edit")({
  loader: async ({ context: { queryClient, project, session }, params }) => {
    const [{ process, versions }, , , , forms] = await Promise.all([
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
      // The reader's own draft, which the editor opens with (AU-11), then the forms it names.
      (async () => {
        const kept = await loadKeptDraft(queryClient, session, "process", process);
        const current = versions.find((v) => v.id === process.current_version_id)?.definition;
        const body = kept?.items.find((u) => u.place === VERSION_PLACE)?.body;
        await Promise.all(
          formsOpenedWith(forms.items, body, current).map((f) =>
            queryClient.ensureQueryData(formDetail(f.id)),
          ),
        );
      })(),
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
