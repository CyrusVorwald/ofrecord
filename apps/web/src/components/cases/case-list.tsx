import type { CaseListItem } from "@ofrecord/schemas";
import type { caseGroups } from "@ofrecord/schemas/lists";
import {
  type UseNavigateResult,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { focusDecision } from "@/components/case/decision-panel";
import { requirementSearch } from "@/components/case/requirement-detail";
import { groupRuns, ListGroup, ListSkeleton } from "@/components/list-rows";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { type Pages, ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { CaseRow } from "./case-row";

type GroupTotals = NonNullable<Output<"list-cases">["group_totals"]>;

const groupKeys = {
  none: () => "",
  process: (row: CaseListItem) => row.process_id,
  final_state: (row: CaseListItem) => row.final_state ?? "active",
};

/**
 * What a case's row menu offers: open it, decide on each requirement waiting on the reader, which
 * opens it with focus on the decision, and copy its link.
 */
function caseActions(
  row: CaseListItem,
  href: string,
  projectSlug: string,
  navigate: UseNavigateResult<string>,
): Action[] {
  return [
    {
      id: "open",
      label: "Open",
      scope: "row",
      kind: "navigate",
      run: () => document.querySelector<HTMLElement>(`a[href="${href}"]`)?.click(),
    },
    ...row.summary.open_requirements
      .filter((r) => r.waiting_on_you)
      .map(
        (r): Action => ({
          id: `decide:${r.id}`,
          label: `Decide on ${r.name}`,
          scope: "row",
          kind: "focus",
          run: async () => {
            await navigate({
              to: "/projects/$projectSlug/cases/$caseId",
              params: { projectSlug, caseId: row.id },
              search: requirementSearch(r.id)({}),
            });
            focusDecision();
          },
        }),
      ),
    copyLinkAction(href),
  ];
}

/**
 * A Project's cases, one row each, grouped as the server grouped them under a heading with the
 * group's name and count; arrow keys or j and k move through every row and Enter opens one. A list
 * read again keeps its rows where they are: `list` names the list, and `pending` says the rows are
 * still the list shown before it.
 */
export function CaseList({
  rows,
  list,
  pending,
  projectSlug,
  group,
  groupTotals,
  more,
}: {
  rows: CaseListItem[];
  list: string;
  pending: boolean;
  projectSlug: string;
  group: (typeof caseGroups)[number];
  groupTotals: GroupTotals | null;
  more?: Pages | undefined;
}) {
  const groupOf = groupKeys[group];
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const shown = useSteadyOrder(rows, list, {
    groupOf: group === "none" ? undefined : groupOf,
    pending,
    memory: `cases@${entry}`,
  });
  const { itemProps, focusFirstLoaded } = useListNavigation(
    shown.map((row) => row.id),
    undefined,
    more?.isFetchingNextPage,
    { primary: true },
  );
  const showProcess = group !== "process" && new Set(rows.map((row) => row.process_id)).size > 1;
  const router = useRouter();
  const navigate = useNavigate();
  const hrefOf = (row: CaseListItem) =>
    router.buildLocation({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug, caseId: row.id },
    }).href;

  return (
    <>
      {groupRuns(shown, groupOf).map((section) => {
        const totals = groupTotals?.find((g) => g.key === section.key);
        return (
          <ListGroup
            key={section.key}
            name={group === "none" ? "Cases" : (totals?.name ?? "")}
            titled={group !== "none"}
            count={totals?.total ?? section.rows.length}
          >
            {section.rows.map((row) => (
              <RowMenu
                key={row.id}
                label={`Case ${row.number}`}
                actions={caseActions(row, hrefOf(row), projectSlug, navigate)}
                render={<li />}
              >
                <CaseRow
                  row={row}
                  projectSlug={projectSlug}
                  showProcess={showProcess}
                  {...itemProps(row.id)}
                />
              </RowMenu>
            ))}
          </ListGroup>
        );
      })}
      <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
    </>
  );
}

export function CaseListSkeleton() {
  return <ListSkeleton rows={5} columns={["number", "title", "wide", "age"]} />;
}
