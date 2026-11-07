import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { requirementSearch } from "@/components/case/requirement-detail";
import { rowClasses, SubjectListPage, useSubjectList } from "@/components/insights/subject-list";
import { RequirementRow } from "@/components/insights/subject-rows";
import { ProjectListLoading } from "@/components/shell/page-header";
import type { Output } from "@/lib/api";
import { useSubjectFields } from "@/lib/query-fields";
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

type Item = Output<"list-requirements">["items"][number];

function RequirementsPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const query = useSubjectList("list-requirements", project.id, search);
  const fields = useSubjectFields(project.id, "requirements", true);
  return (
    <SubjectListPage<Item>
      project={project}
      title="Steps"
      noun={["step", "steps"]}
      query={query}
      search={search}
      fields={fields}
      onFilter={(filter) => void navigate({ search: { ...search, filter } })}
      row={(r) => {
        const to = {
          to: "/projects/$projectSlug/cases/$caseId",
          params: { projectSlug: project.slug, caseId: r.case_id },
          search: requirementSearch(r.requirement_id)({}),
        } as const;
        return {
          label: `${r.requirement_name} on Case ${r.case_number}`,
          href: router.buildLocation(to).href,
          link: (props) => (
            <Link {...to} {...props} className={rowClasses}>
              <RequirementRow requirement={r} />
            </Link>
          ),
        };
      }}
    />
  );
}
