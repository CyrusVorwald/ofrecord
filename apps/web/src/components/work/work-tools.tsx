import type { AssignmentListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Tip } from "@ofrecord/ui/components/tip";
import { SlidersHorizontalIcon } from "lucide-react";
import { useMemo } from "react";
import {
  FilterChips,
  FilterMenu,
  filterActions,
  headerIcon,
  type ListFilter,
} from "@/components/list-tools";
import { useActions } from "@/lib/actions";
import type { Project } from "@/lib/tables";
import {
  type Deadline,
  deadlines,
  filtered,
  type WorkFilters,
  type WorkOrder,
  type WorkPatch,
  type WorkSearch,
  workOrders,
} from "@/lib/work";

const deadlineWords: Record<Deadline, string> = {
  overdue: "Overdue",
  soon: "Due soon",
  later: "Later",
};
const orderWords: Record<WorkOrder, string> = {
  deadline: "Deadline",
  waiting: "Longest waiting",
  newest: "Newest",
};
const FILTER = "work-filter";

type Filter = ListFilter<keyof WorkFilters>;

/**
 * The filters My work can set from the rows it holds: the deadline group; the requirement, by the
 * names the rows carry, when more than one; the Project, when the reader sees several.
 */
function filtersOf(rows: AssignmentListItem[], projects: Project[]): Filter[] {
  const names = [...new Set(rows.map((row) => row.requirement_name))].sort();
  return [
    {
      key: "due",
      name: "Deadline",
      values: deadlines.map((due) => ({ value: due, label: deadlineWords[due] })),
    },
    ...(names.length > 1
      ? [
          {
            key: "ask" as const,
            name: "Requirement",
            values: names.map((name) => ({ value: name, label: name })),
          },
        ]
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
  ];
}

/**
 * My work's list tools, as Linear's list header has them: Filter and Display, a round icon each,
 * then each filter set as a chip that clears it. Filter sets the deadline group, the requirement,
 * or the Project; f opens it. Display orders the rows by deadline, in its groups, or by how long
 * each has waited. Each choice is in the palette too, and each is a new address, so Back undoes it.
 */
export function WorkTools({
  rows,
  projects,
  search,
  go,
}: {
  rows: AssignmentListItem[];
  projects: Project[];
  search: WorkSearch;
  go: (patch: WorkPatch) => void;
}) {
  const filters = useMemo(() => filtersOf(rows, projects), [rows, projects]);
  const order: WorkOrder = search.order ?? "deadline";
  const setOrder = (next: WorkOrder) => go({ order: next === "deadline" ? undefined : next });
  const set = (key: keyof WorkFilters, value: string | undefined) => go({ [key]: value });
  const chosenOf = (key: keyof WorkFilters) => search[key];
  useActions(
    filterActions(
      filters,
      chosenOf,
      set,
      FILTER,
      workOrders.map((o) => ({
        id: `order-${o}`,
        label: `Order: ${orderWords[o]}`,
        current: o === order,
        keywords: ["sort", "display"],
        run: () => setOrder(o),
      })),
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
        clear={() => go({ due: undefined, ask: undefined, project: undefined })}
        any={filtered(search)}
      />
      <DropdownMenu>
        <Tip label="Display options">
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                touch
                aria-label={`Display options, ordered by ${orderWords[order].toLowerCase()}`}
                className={headerIcon}
              />
            }
          >
            <SlidersHorizontalIcon aria-hidden />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="min-w-52">
          <DropdownMenuRadioGroup value={order} onValueChange={(next: WorkOrder) => setOrder(next)}>
            <DropdownMenuLabel>Ordering</DropdownMenuLabel>
            {workOrders.map((o) => (
              <DropdownMenuRadioItem key={o} value={o} className="max-md:min-h-11">
                {orderWords[o]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
