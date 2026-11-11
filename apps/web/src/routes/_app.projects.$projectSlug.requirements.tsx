import { createFileRoute } from "@tanstack/react-router";
import { RequirementsList } from "@/components/insights/requirements-list";
import { ProjectListLoading } from "@/components/shell/page-header";
import { loadSubjectList, readSubjectSearch } from "@/lib/subject-search";
import { useProject } from "@/lib/tables";

/**
 * The Requirements list (docs/client/lists.md, Insights and the Decisions list; wave 6):
 * where a drill on requirements lands, and a list a person works in (wave 7, CL-2, CL-6). Its
 * filter is the case query over case requirements, in the address; a list's cases come as `case
 * matches` their filter. The server orders it by what needs a look.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/requirements")({
  validateSearch: readSubjectSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient, project }, deps, cause }) =>
    loadSubjectList(queryClient, "list-requirements", project.id, deps, cause),
  pendingComponent: () => <ProjectListLoading title="Steps" />,
  component: RequirementsPage,
});

function RequirementsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <RequirementsList
      project={useProject()}
      search={search}
      onFilter={(filter) => void navigate({ search: { ...search, filter } })}
    />
  );
}
