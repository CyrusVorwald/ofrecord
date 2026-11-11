import { createFileRoute } from "@tanstack/react-router";
import { DecisionsList } from "@/components/insights/decisions-list";
import { ProjectListLoading } from "@/components/shell/page-header";
import { loadSubjectList, readSubjectSearch } from "@/lib/subject-search";
import { useProject } from "@/lib/tables";

/**
 * The Decisions list (docs/client/lists.md, Insights and the Decisions list; wave 6): where a drill on
 * decisions lands, and how a supervisor reads how decisions were made, a list a person works in
 * (wave 7, CL-2, CL-6). Its filter is the case query over decisions, in the address, set through the
 * Filter menu (evidence opened among its fields); a list's cases come as `case matches` their
 * filter. A row opens its case on the decided requirement.
 */

export const Route = createFileRoute("/_app/projects/$projectSlug/decisions")({
  validateSearch: readSubjectSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient, project }, deps, cause }) =>
    loadSubjectList(queryClient, "list-decisions", project.id, deps, cause),
  pendingComponent: () => <ProjectListLoading title="Decisions" />,
  component: DecisionsPage,
});

function DecisionsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <DecisionsList
      project={useProject()}
      search={search}
      onFilter={(filter) => void navigate({ search: { ...search, filter } })}
    />
  );
}
