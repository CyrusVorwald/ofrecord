import { createFileRoute } from "@tanstack/react-router";
import { ProjectPage } from "@/components/settings/project";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { managesDefinitions, mayRun } from "@/lib/session";
import {
  definitionSummaries,
  formList,
  grantList,
  memberList,
  objectList,
  policyList,
  processList,
  roleList,
  templateList,
} from "@/lib/tables";

/**
 * One project's settings, by its slug, archived or not; the page says when the reader does not
 * configure it. The parameter is not `projectSlug`, which the sidebar reads as the project shown.
 */
export const Route = createFileRoute("/_app/settings/projects/$slug")({
  loader: async ({ context: { projects, queryClient, session }, params }) => {
    const project = projects.find((p) => p.slug === params.slug);
    if (!project || project.archived_at) return;
    const definitions = managesDefinitions(session, project.id);
    await Promise.all([
      // Who holds a role here, read with the page, so its People section opens complete.
      queryClient.ensureQueryData(grantList),
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(roleList),
      definitions && queryClient.ensureQueryData(processList(project.id)),
      definitions && queryClient.ensureQueryData(objectList(project.id)),
      definitions && queryClient.ensureQueryData(formList(project.id)),
      definitions && queryClient.ensureQueryData(policyList(project.id)),
      definitions && queryClient.ensureQueryData(definitionSummaries(project.id)),
      mayRun(session, "enable-template", project.id) &&
        queryClient.ensureQueryData(templateList(project.id)),
    ]);
  },
  pendingComponent: () => <SettingsLoading section="Projects" />,
  component: function Page() {
    return <ProjectPage slug={Route.useParams().slug} />;
  },
});
