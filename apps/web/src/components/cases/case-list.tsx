import type { CaseListItem } from "@ofrecord/schemas";
import {
  type UseNavigateResult,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { Fragment, useEffect } from "react";
import { focusDecision } from "@/components/case/decision-panel";
import { requirementSearch } from "@/components/case/requirement-detail";
import { GroupHeading, groupRuns, ListGroup } from "@/components/list-rows";
import { copyLinkAction, openLinkAction, RowMenu } from "@/components/row-menu";
import { RowCheckbox, selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import type { ListDisplay } from "@/lib/case-list";
import { mayRun, type Session, useSession } from "@/lib/session";
import { hasUnread, remindable, remindItem, useCaseActs } from "./case-acts";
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
  /**
   * Where a grouping by a field of several values places each row, from every page read: a Case
   * in each of its groups; null for a grouping of one value.
   */
  placements: NonNullable<Listed["placements"]> | null;
  columnValues: Record<string, Record<string, string>>;
}

/** A row in its place: the Case, its group and sub-group, and an id for the place alone. */
interface Placed {
  id: string;
  row: CaseListItem;
  group: string;
  sub: string;
}

/** The list's rows in their places: each Case once, or once in each of its groups. */
function placedRows(
  rows: CaseListItem[],
  places: Pick<ListPlaces, "placements" | "subGroupKeys">,
  groupOfRow: (row: CaseListItem) => string,
): Placed[] {
  if (!places.placements)
    return rows.map((row) => ({
      id: row.id,
      row,
      group: groupOfRow(row),
      sub: places.subGroupKeys[row.id] ?? "",
    }));
  // A row the store says left the list leaves each of its places.
  const byId = new Map(rows.map((row) => [row.id, row]));
  return places.placements.flatMap((p) => {
    const row = byId.get(p.id);
    return row
      ? [
          {
            id: `${p.id}~${p.group_key}~${p.sub_group_key}`,
            row,
            group: p.group_key,
            sub: p.sub_group_key,
          },
        ]
      : [];
  });
}

/** "1 also in another group": how many of a group's cases also show in another, said beside its count. */
const sharedNote = (shared: number | undefined) =>
  shared ? `${shared} also in another group` : undefined;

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

/** What a row's menu may do beside opening and deciding, and who is asking. */
interface RowActs {
  acts: ReturnType<typeof useCaseActs>;
  session: Session;
}

/**
 * Follow or Unfollow, Mark as read while it has comments the reader has not, Reassign each open
 * requirement for a reader who manages assignments, and Remind about each open requirement someone
 * else can act on, for a reader who may (wave 7, CL-3): few, and only what applies, as Linear's
 * menu is.
 */
function moreActions(row: CaseListItem, { acts, session }: RowActs): Action[] {
  const menu = (
    id: string,
    label: string,
    run: () => unknown,
    kind: Action["kind"] = "soft",
    opens?: true,
  ) => ({ id, label, scope: "row", kind, run, opens }) satisfies Action;
  const reassignable = mayRun(session, "reassign", row.project_id)
    ? row.summary.open_requirements.filter((r) => !r.waiting_on_you)
    : [];
  const remind = row.summary.may_remind ? remindable(row) : [];
  return [
    row.summary.following
      ? menu("unfollow", "Unfollow", () => acts.follow([row], false))
      : menu("follow", "Follow", () => acts.follow([row], true)),
    ...(hasUnread(row) ? [menu("read", "Mark as read", () => acts.markRead([row]))] : []),
    ...reassignable.map((r) =>
      menu(`reassign:${r.id}`, `Reassign ${r.name}…`, () => acts.reassign(row, r.id), "focus"),
    ),
    ...remind.map((r) =>
      menu(
        `remind:${r.id}`,
        `Remind about ${r.name}…`,
        () => acts.remind([remindItem(row, r)]),
        "focus",
        true,
      ),
    ),
  ];
}

/**
 * What a case's row menu offers: open it, decide on each requirement waiting on the reader, which
 * opens it with focus on the decision, follow it, mark it read, reassign or remind, select it, and
 * copy its link.
 */
function caseActions(
  row: CaseListItem,
  placeId: string,
  href: string,
  projectSlug: string,
  navigate: UseNavigateResult<string>,
  picked: RowSelection,
  more: RowActs,
): Action[] {
  return [
    openLinkAction(href, navigate),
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
    ...moreActions(row, more),
    selectAction(placeId, picked),
    copyLinkAction(href, `Case ${row.number}`),
  ];
}

/** What a group of Cases with no value for the grouping is called, by grouping. */
const emptyGroupNames: Partial<Record<ListDisplay["group"], string>> = {
  stage: "No active stage",
  waiting_on: "Waiting on nothing",
};

/** A group's name as its heading says it; a Case with no value for the grouping is in "No value". */
const groupName = (group: ListDisplay["group"], name: string | undefined) =>
  name ? name : (emptyGroupNames[group] ?? "No value");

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
  onPicked,
  onExport,
  asOf = false,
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
  /** Told the cases picked as the pick changes, which the list's menu exports (wave 7, RL-1). */
  onPicked?: (caseIds: readonly string[]) => void;
  /** Exports the cases picked, from the selection bar (second review N9). */
  onExport?: ((caseIds: readonly string[]) => Promise<unknown>) | undefined;
  /** Whether the list is read as of an earlier time (`as_of`), when no one may remind. */
  asOf?: boolean;
}) {
  const group = display.group;
  const keyOf = groupOf(group, places.groupKeys);
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const shown = useSteadyOrder(placedRows(rows, places, keyOf), list, {
    groupOf: group === "none" ? undefined : (p: Placed) => p.group,
    pending,
    memory: `cases@${entry}`,
  });
  const {
    itemProps,
    focusFirstLoaded,
    selection: placesPicked,
  } = useListNavigation(
    shown.map((p) => p.id),
    undefined,
    more?.isFetchingNextPage,
    {
      primary: true,
      selectable: true,
    },
  );
  // A Case is picked when any of its places is.
  const pickedCases = new Set(shown.filter((p) => placesPicked.ids.has(p.id)).map((p) => p.row.id));
  const picked: RowSelection = { ...placesPicked, ids: pickedCases };
  const pickedKey = [...pickedCases].sort().join();
  useEffect(() => {
    onPicked?.(pickedKey ? pickedKey.split(",") : []);
  }, [pickedKey, onPicked]);
  const uniqueRows = [...new Map(shown.map((p) => [p.row.id, p.row])).values()];
  const showProcess =
    display.columns.includes("process") &&
    group !== "process" &&
    new Set(rows.map((row) => row.process_id)).size > 1;
  const router = useRouter();
  const navigate = useNavigate();
  const acts = useCaseActs(projectSlug);
  const rowActs = { acts, session: useSession() };
  const hrefOf = (row: CaseListItem) =>
    router.buildLocation({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug, caseId: row.id },
    }).href;

  return (
    <>
      {groupRuns(shown, (p: Placed) => p.group).map((section) => {
        const totals = places.groupTotals?.find((g) => g.key === section.key);
        const note = sharedNote(totals?.shared);
        const name = group === "none" ? "Cases" : groupName(group, totals?.name);
        const count = totals?.total ?? section.rows.length;
        const rowsOf = (placed: Placed[]) =>
          placed.map(({ id, row }) => (
            <RowMenu
              key={id}
              label={`Case ${row.number}`}
              actions={caseActions(
                row,
                id,
                hrefOf(row),
                projectSlug,
                navigate,
                placesPicked,
                rowActs,
              )}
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
                {...itemProps(id)}
              />
              <RowCheckbox
                label={`Select Case ${row.number}`}
                checked={placesPicked.ids.has(id)}
                selecting={placesPicked.ids.size > 0}
                tabIndex={itemProps(id).tabIndex}
                onToggle={(range) => placesPicked.toggle(id, range)}
                className="max-md:order-first md:absolute md:inset-y-0 md:left-1 md:z-10 md:w-6"
              />
            </RowMenu>
          ));
        if (!display.sub_group || group === "none") {
          return (
            <ListGroup
              key={section.key}
              name={name}
              titled={group !== "none"}
              count={count}
              note={note}
            >
              {rowsOf(section.rows)}
            </ListGroup>
          );
        }
        return (
          <Fragment key={section.key}>
            <GroupHeading name={name} count={count} note={note} />
            {groupRuns(section.rows, (p: Placed) => p.sub).map((sub) => {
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
                  note={sharedNote(subTotals?.shared)}
                >
                  {rowsOf(sub.rows)}
                </ListGroup>
              );
            })}
          </Fragment>
        );
      })}
      <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
      <CaseSelection
        rows={uniqueRows}
        selection={picked}
        hrefOf={hrefOf}
        acts={acts}
        asOf={asOf}
        onExport={onExport}
      />
      {acts.dialog}
    </>
  );
}
