import { timelinessWords } from "@ofrecord/schemas/query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  readSubjectSearch,
  rowClasses,
  SubjectListPage,
  useSubjectList,
} from "@/components/insights/subject-list";
import type { Output } from "@/lib/api";
import { formatAge } from "@/lib/format";
import { useProject } from "@/lib/tables";

/**
 * The Requirements list (docs/client-architecture.md, Insights and the Decisions list; wave 6):
 * where a drill on requirements lands. Its filter is the case query over case requirements, in
 * the address; a list's cases come as `case matches` their filter.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/requirements")({
  validateSearch: readSubjectSearch,
  component: RequirementsPage,
});

type Item = Output<"list-requirements">["items"][number];

function RequirementsPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const query = useSubjectList("list-requirements", search);
  return (
    <SubjectListPage<Item>
      title="Requirements"
      noun={["requirement", "requirements"]}
      query={query}
      filtered={search.filter !== undefined}
      onClear={() => void navigate({ search: { as_of: search.as_of } })}
      row={(r) => <RequirementRow key={r.id} requirement={r} projectSlug={project.slug} />}
    />
  );
}

/** "Case 12 · Harbor Office Supply · Budget review · Overdue · opened 3d" , the row a link to its case. */
function RequirementRow({
  requirement: r,
  projectSlug,
}: {
  requirement: Item;
  projectSlug: string;
}) {
  const parts = [
    r.requirement_name,
    timelinessWords[r.timeliness],
    ...(r.opened_at ? [`opened ${formatAge(r.opened_at)}`] : []),
    ...(r.closed_at ? [`closed ${formatAge(r.closed_at)}`] : []),
  ];
  return (
    <li className="border-b">
      <Link
        to="/projects/$projectSlug/cases/$caseId"
        params={{ projectSlug, caseId: r.case_id }}
        className={rowClasses}
      >
        <span className="text-muted-foreground tabular-nums">Case {r.case_number}</span>
        <span className="truncate font-medium">{r.case_title}</span>
        <span className="w-full truncate text-muted-foreground md:w-auto md:flex-1">
          {parts.join(" · ")}
        </span>
      </Link>
    </li>
  );
}
