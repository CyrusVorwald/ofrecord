import type { CaseListItem } from "@ofrecord/schemas";
import type { caseGroups } from "@ofrecord/schemas/lists";
import { useLocation } from "@tanstack/react-router";
import { groupRuns, ListGroup, ListSkeleton } from "@/components/list-rows";
import { type Pages, ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { Output } from "@/lib/api";
import { CaseRow } from "./case-row";

type GroupTotals = NonNullable<Output<"list-cases">["group_totals"]>;

const groupKeys = {
  none: () => "",
  process: (row: CaseListItem) => row.process_id,
  final_state: (row: CaseListItem) => row.final_state ?? "active",
};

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
              <li key={row.id}>
                <CaseRow
                  row={row}
                  projectSlug={projectSlug}
                  showProcess={showProcess}
                  {...itemProps(row.id)}
                />
              </li>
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
