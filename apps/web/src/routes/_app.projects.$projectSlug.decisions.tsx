import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { requirementSearch } from "@/components/case/requirement-detail";
import { rowClasses, SubjectListPage, useSubjectList } from "@/components/insights/subject-list";
import { DecisionLine } from "@/components/insights/subject-rows";
import { ProjectListLoading } from "@/components/shell/page-header";
import type { Output } from "@/lib/api";
import { useSubjectFields } from "@/lib/query-fields";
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

type Item = Output<"list-decisions">["items"][number];

function DecisionsPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const query = useSubjectList("list-decisions", project.id, search);
  const fields = useSubjectFields(project.id, "decisions", true);
  return (
    <SubjectListPage<Item>
      project={project}
      title="Decisions"
      noun={["decision", "decisions"]}
      query={query}
      search={search}
      fields={fields}
      onFilter={(filter) => void navigate({ search: { ...search, filter } })}
      row={(d) => {
        const to = {
          to: "/projects/$projectSlug/cases/$caseId",
          params: { projectSlug: project.slug, caseId: d.case_id },
          search: requirementSearch(d.requirement_id)({}),
        } as const;
        return {
          label: `${d.outcome} on ${d.requirement_name}, Case ${d.case_number}`,
          href: router.buildLocation(to).href,
          link: (props) => (
            <Link {...to} {...props} className={rowClasses}>
              <DecisionLine decision={d} />
            </Link>
          ),
        };
      }}
    />
  );
}
