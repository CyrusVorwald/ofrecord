import {
  DisplayMenu,
  FilterChips,
  FilterMenu,
  filterActions,
  type ListFilter,
  useProcessValues,
} from "@/components/list-tools";
import { useActions } from "@/lib/actions";
import type { Project } from "@/lib/tables";
import {
  type Deadline,
  deadlines,
  filtered,
  type WorkFilters,
  type WorkGrouping,
  type WorkOrder,
  type WorkPatch,
  type WorkSearch,
  whoseValues,
  workGroupings,
  workOrders,
} from "@/lib/work";

const deadlineWords: Record<Deadline, string> = {
  overdue: "Overdue",
  due_soon: "Due soon",
  later: "Later",
};
const orderWords: Record<WorkOrder, string> = {
  deadline: "Deadline",
  waiting: "Longest waiting",
  newest: "Newest",
};
const whoseWords: Record<(typeof whoseValues)[number], string> = {
  // A row naming the reader, or one whose delegation to them is in force (review N4).
  named: "Named",
  shared: "Shared",
};
const groupingWords: Record<WorkGrouping, string> = {
  deadline: "Deadline",
  checks: "What the checks found",
};
const FILTER = "work-filter";

type Filter = ListFilter<keyof WorkFilters>;

type Values = ListFilter<string>["values"];

/** `values`, with the one chosen kept though nothing names it now, so its chip still says it. */
const withChosen = (values: Values, chosen: string | undefined): Values =>
  chosen === undefined || values.some((v) => v.value === chosen)
    ? values
    : [...values, { value: chosen, label: chosen }];

/**
 * The filters My work offers: the deadline group; whose, one naming the reader or shared in a
 * role's pool (IW-4); the requirement, by the names the server says
 * the other filters keep (`requirement_names`), when more than one or one is chosen; the Project,
 * when the reader sees several; and the process, from the processes of the Projects they see.
 */
function useFilters(requirements: string[], projects: Project[], search: WorkSearch): Filter[] {
  const processes = useProcessValues(projects);
  const names = withChosen(
    requirements.map((name) => ({ value: name, label: name })),
    search.ask,
  );
  return [
    {
      key: "due",
      name: "Deadline",
      values: deadlines.map((due) => ({ value: due, label: deadlineWords[due] })),
    },
    {
      key: "whose",
      name: "Whose",
      values: whoseValues.map((whose) => ({ value: whose, label: whoseWords[whose] })),
    },
    ...(names.length > 1 || search.ask
      ? [{ key: "ask" as const, name: "Requirement", values: names }]
      : []),
    ...(projects.length > 1
      ? [
          {
            key: "project" as const,
            name: "Project",
            values: projects.map((p) => ({ value: p.id, label: p.name })),
          },
        ]
      : []),
    ...(processes.length > 0
      ? [{ key: "process" as const, name: "Process", values: processes }]
      : []),
  ];
}

/**
 * My work's list tools, as Linear's list header has them: Filter and Display, a round icon each,
 * then each filter set as a chip that clears it. Filter sets the deadline group, whose, the requirement,
 * the Project, or the process; f opens it. The server filters and orders, so each choice reaches
 * every row, not only those read. Display orders the rows by deadline, in its groups, or by how long
 * each has waited; by deadline, it groups them by the deadline or by what the checks found. Each choice is in the palette too, and each is a new address, so Back undoes it.
 */
export function WorkTools({
  requirements,
  projects,
  search,
  go,
}: {
  /** The requirement names the server says the other filters keep. */
  requirements: string[];
  projects: Project[];
  search: WorkSearch;
  go: (patch: WorkPatch) => void;
}) {
  const filters = useFilters(requirements, projects, search);
  const order: WorkOrder = search.order ?? "deadline";
  const setOrder = (next: WorkOrder) =>
    go({
      order: next === "deadline" ? undefined : next,
      ...(next === "deadline" ? {} : { grouping: undefined }),
    });
  const grouping: WorkGrouping = search.grouping ?? "deadline";
  const setGrouping = (next: WorkGrouping) =>
    go({ grouping: next === "deadline" ? undefined : next, order: undefined });
  const set = (key: keyof WorkFilters, value: string | undefined) => go({ [key]: value });
  const chosenOf = (key: keyof WorkFilters) => search[key];
  useActions(
    filterActions(
      filters,
      chosenOf,
      set,
      FILTER,
      workOrders
        .map((o) => ({
          id: `order-${o}`,
          label: `Order: ${orderWords[o]}`,
          current: o === order,
          keywords: ["sort", "display"],
          run: () => setOrder(o),
        }))
        .concat(
          workGroupings.map((g) => ({
            id: `group-${g}`,
            label: `Group by: ${groupingWords[g]}`,
            current: order === "deadline" && g === grouping,
            keywords: ["group", "display", "checks"],
            run: () => setGrouping(g),
          })),
        ),
    ),
  );
  return (
    <div className="flex min-w-0 items-center gap-1">
      <FilterChips filters={filters} chosenOf={chosenOf} set={set} filterId={FILTER} />
      <FilterMenu
        id={FILTER}
        filters={filters}
        chosenOf={chosenOf}
        set={set}
        clear={() =>
          go({
            due: undefined,
            ask: undefined,
            whose: undefined,
            project: undefined,
            process: undefined,
          })
        }
        any={filtered(search)}
      />
      <DisplayMenu
        label={`Display options, ordered by ${orderWords[order].toLowerCase()}`}
        orders={workOrders.map((o) => ({ value: o, label: orderWords[o] }))}
        order={order}
        onOrder={setOrder}
        grouping={
          order === "deadline"
            ? {
                values: workGroupings.map((g) => ({ value: g, label: groupingWords[g] })),
                value: grouping,
                onGroup: (g) => setGrouping(g as WorkGrouping),
              }
            : undefined
        }
      />
    </div>
  );
}
