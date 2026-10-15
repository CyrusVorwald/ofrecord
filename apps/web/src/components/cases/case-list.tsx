import type { CaseListItem } from "@ofrecord/schemas";
import {
  type UseNavigateResult,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { Fragment } from "react";
import { focusDecision } from "@/components/case/decision-panel";
import { requirementSearch } from "@/components/case/requirement-detail";
import { GroupHeading, groupRuns, ListGroup } from "@/components/list-rows";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { RowCheckbox, selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import type { ListDisplay } from "@/lib/case-list";
import { CaseRow } from "./case-row";
import { CaseSelection } from "./case-selection";

type Listed = Output<"list-cases">;
/** What a list's first page and every page say of its groups, its sub-groups, and its columns. */
export interface ListPlaces {
  groupTotals: Listed["group_totals"];
  subGroupTotals: Listed["sub_group_totals"];
  /** Each row's group and sub-group by its id, from every page read. */
  groupKeys: Record<string, string>;
  subGroupKeys: Record<string, string>;
  columnValues: Record<string, Record<string, string>>;
}

/**
 * The group a row is in: by its own Process or state, so a row the store changes moves at once;
 * by the key the server gave it for any other grouping.
 */
const groupOf =
  (group: ListDisplay["group"], keys: Record<string, string>) => (row: CaseListItem) =>
    group === "none"
      ? ""
      : group === "process"
        ? row.process_id
        : group === "final_state"
          ? (row.final_state ?? "active")
          : (keys[row.id] ?? "");

/**
 * What a case's row menu offers: open it, decide on each requirement waiting on the reader, which
 * opens it with focus on the decision, select it, and copy its link.
 */
function caseActions(
  row: CaseListItem,
  href: string,
  projectSlug: string,
  navigate: UseNavigateResult<string>,
  picked: RowSelection,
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
    selectAction(row.id, picked),
    copyLinkAction(href),
  ];
}

/** A group's name as its heading says it; a Case with no value for the grouping is in "No value". */
const groupName = (group: ListDisplay["group"], name: string | undefined) =>
  name ? name : group === "stage" ? "No active stage" : "No value";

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
  display,
  places,
  columnNames = {},
  more,
}: {
  rows: CaseListItem[];
  list: string;
  pending: boolean;
  projectSlug: string;
  display: ListDisplay;
  places: ListPlaces;
  /** An Attribute column's name by `attribute:<id>`. */
  columnNames?: Record<string, string>;
  more?: Pages | undefined;
}) {
  const group = display.group;
  const keyOf = groupOf(group, places.groupKeys);
  const subOf = (row: CaseListItem) => places.subGroupKeys[row.id] ?? "";
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const shown = useSteadyOrder(rows, list, {
    groupOf: group === "none" ? undefined : keyOf,
    pending,
    memory: `cases@${entry}`,
  });
  const {
    itemProps,
    focusFirstLoaded,
    selection: picked,
  } = useListNavigation(
    shown.map((row) => row.id),
    undefined,
    more?.isFetchingNextPage,
    {
      primary: true,
      selectable: true,
    },
  );
  const showProcess =
    display.columns.includes("process") &&
    group !== "process" &&
    new Set(rows.map((row) => row.process_id)).size > 1;
  const router = useRouter();
  const navigate = useNavigate();
  const hrefOf = (row: CaseListItem) =>
    router.buildLocation({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug, caseId: row.id },
    }).href;

  return (
    <>
      {groupRuns(shown, keyOf).map((section) => {
        const totals = places.groupTotals?.find((g) => g.key === section.key);
        const name = group === "none" ? "Cases" : groupName(group, totals?.name);
        const count = totals?.total ?? section.rows.length;
        const rowsOf = (rows: CaseListItem[]) =>
          rows.map((row) => (
            <RowMenu
              key={row.id}
              label={`Case ${row.number}`}
              actions={caseActions(row, hrefOf(row), projectSlug, navigate, picked)}
              render={<li className="group/row relative flex items-stretch" />}
            >
              <CaseRow
                row={row}
                projectSlug={projectSlug}
                showProcess={showProcess}
                columns={display.columns}
                values={places.columnValues[row.id]}
                columnNames={columnNames}
                selectable
                {...itemProps(row.id)}
              />
              <RowCheckbox
                label={`Select Case ${row.number}`}
                checked={picked.ids.has(row.id)}
                selecting={picked.ids.size > 0}
                tabIndex={itemProps(row.id).tabIndex}
                onToggle={(range) => picked.toggle(row.id, range)}
                className="max-md:order-first md:absolute md:inset-y-0 md:left-1 md:z-10 md:w-6"
              />
            </RowMenu>
          ));
        if (!display.sub_group || group === "none") {
          return (
            <ListGroup key={section.key} name={name} titled={group !== "none"} count={count}>
              {rowsOf(section.rows)}
            </ListGroup>
          );
        }
        return (
          <Fragment key={section.key}>
            <GroupHeading name={name} count={count} />
            {groupRuns(section.rows, subOf).map((sub) => {
              const subTotals = places.subGroupTotals?.find(
                (g) => g.group_key === section.key && g.key === sub.key,
              );
              return (
                <ListGroup
                  key={sub.key}
                  name={`${name}, ${groupName(display.sub_group ?? "none", subTotals?.name)}`}
                  title={groupName(display.sub_group ?? "none", subTotals?.name)}
                  titled
                  level={3}
                  count={subTotals?.total ?? sub.rows.length}
                >
                  {rowsOf(sub.rows)}
                </ListGroup>
              );
            })}
          </Fragment>
        );
      })}
      <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
      <CaseSelection rows={shown} selection={picked} hrefOf={hrefOf} />
    </>
  );
}
