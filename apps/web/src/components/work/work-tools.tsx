import type { AssignmentListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Tip } from "@ofrecord/ui/components/tip";
import { ListFilterIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useMemo } from "react";
import { bind, inGroup, useActions } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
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
/** What none chosen reads as in a filter's menu. */
const ANY = "";
/** The key that opens Filter, as Linear's f does, from anywhere but a field, a dialog, or a menu. */
const FILTER_KEY = bind("f");
const FILTER = "work-filter";

type Patch = WorkPatch;
/** One filter the menu offers: its name, its values, and which is set. */
type Filter = {
  key: keyof WorkFilters;
  name: string;
  values: { value: string; label: string }[];
};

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
  go: (patch: Patch) => void;
}) {
  const filters = useMemo(() => filtersOf(rows, projects), [rows, projects]);
  const order: WorkOrder = search.order ?? "deadline";
  const setOrder = (next: WorkOrder) => go({ order: next === "deadline" ? undefined : next });
  useActions(
    useMemo(
      () => [
        {
          id: "work-filter",
          label: "Filter",
          key: FILTER_KEY,
          scope: "page" as const,
          kind: "focus" as const,
          opens: true,
          run: () => document.getElementById(FILTER)?.click(),
        },
        ...inGroup("Filter and display", [
          ...filters.flatMap((filter) =>
            filter.values.map((v) => ({
              id: `filter-${filter.key}-${v.value}`,
              label: `${filter.name}: ${v.label}`,
              current: search[filter.key] === v.value,
              keywords: ["filter"],
              kind: "soft" as const,
              run: () => go({ [filter.key]: v.value }),
            })),
          ),
          ...workOrders.map((o) => ({
            id: `order-${o}`,
            label: `Order: ${orderWords[o]}`,
            current: o === order,
            keywords: ["sort", "display"],
            kind: "soft" as const,
            run: () => setOrder(o),
          })),
        ]),
      ],
      [filters, search, order, go],
    ),
  );
  const chips = filters.filter((filter) => search[filter.key] !== undefined);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {chips.map((filter) => {
        const label = filter.values.find((v) => v.value === search[filter.key])?.label;
        return (
          <span
            key={filter.key}
            className="flex h-7 shrink-0 items-center gap-1 rounded-full border pl-2.5 text-xs max-md:hidden"
          >
            <span className="text-muted-foreground">{filter.name}</span>
            {label}
            <Button
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label={`Clear ${filter.name.toLowerCase()}`}
              onClick={() => {
                go({ [filter.key]: undefined });
                focusShown(document.getElementById(FILTER));
              }}
            >
              <XIcon aria-hidden />
            </Button>
          </span>
        );
      })}
      <FilterMenu filters={filters} search={search} go={go} />
      <DropdownMenu>
        <Tip label="Display options">
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                touch
                aria-label={`Display options, ordered by ${orderWords[order].toLowerCase()}`}
                className="rounded-full text-muted-foreground"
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

/** Filter's menu: each filter a group of choices, Any first, and Clear filters once any is set. */
function FilterMenu({
  filters,
  search,
  go,
}: {
  filters: Filter[];
  search: WorkSearch;
  go: (patch: Patch) => void;
}) {
  return (
    <DropdownMenu>
      <Tip label="Filter" shortcut={FILTER_KEY.display}>
        <DropdownMenuTrigger
          render={
            <Button
              id={FILTER}
              variant="ghost"
              size="icon-sm"
              touch
              aria-label={filtered(search) ? "Filter, filters set" : "Filter"}
              aria-keyshortcuts={FILTER_KEY.aria}
              className="rounded-full text-muted-foreground"
            />
          }
        >
          <ListFilterIcon aria-hidden />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="min-w-52">
        {filters.map((filter, index) => (
          <DropdownMenuRadioGroup
            key={filter.key}
            value={search[filter.key] ?? ANY}
            onValueChange={(value: string) =>
              go({ [filter.key]: value === ANY ? undefined : value })
            }
          >
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{filter.name}</DropdownMenuLabel>
            <DropdownMenuRadioItem value={ANY} className="max-md:min-h-11">
              Any
            </DropdownMenuRadioItem>
            {filter.values.map((v) => (
              <DropdownMenuRadioItem key={v.value} value={v.value} className="max-md:min-h-11">
                {v.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ))}
        {filtered(search) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem
                className="max-md:min-h-11"
                onClick={() => go({ due: undefined, ask: undefined, project: undefined })}
              >
                Clear filters
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
