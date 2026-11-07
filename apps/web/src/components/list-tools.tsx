import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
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
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ListFilterIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { KeyTip } from "@/components/key-tip";
import { type Action, bind, inGroup } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { organizationProcessList, type Project } from "@/lib/tables";

// The tools a list's header has, as Linear's do: Filter, a round icon whose menu sets each filter,
// and each filter set as a chip that clears it. My work and the Inbox share them.

/** The key that opens Filter, as Linear's f does, from anywhere but a field, a dialog, or a menu. */
const FILTER_KEY = bind("f");

/** What none chosen reads as in a filter's menu. */
const ANY = "";

/** One filter a list offers: its key in the address, its name, and its values. */
export interface ListFilter<K extends string> {
  key: K;
  name: string;
  values: { value: string; label: string }[];
}

/**
 * The processes of `projects`, as a filter's values, from one read of every Project's processes:
 * a read per Project queued the page's own reads behind them.
 */
export function useProcessValues(projects: Project[]): ListFilter<string>["values"] {
  const of = new Set(projects.map((p) => p.id));
  return (
    useQuery(organizationProcessList)
      .data?.items.filter((p) => of.has(p.project_id))
      .map((p) => ({ value: p.id, label: p.name })) ?? []
  );
}

/**
 * What a list's tools offer the keys and the palette: f opens Filter, `filterId`; each filter's
 * values under "Filter and display", then `display`, the list's own order and display choices, each
 * found by the starts of its words, so a word typed for a case never lands on a filter (D-8).
 */
export function filterActions<K extends string>(
  filters: ListFilter<K>[],
  chosenOf: (key: K) => string | undefined,
  set: (key: K, value: string) => void,
  filterId: string,
  display: Omit<Action, "group" | "scope" | "kind">[],
): Action[] {
  return [
    {
      id: filterId,
      label: "Filter",
      key: FILTER_KEY,
      scope: "page",
      kind: "focus",
      opens: true,
      run: () => document.getElementById(filterId)?.click(),
    },
    ...inGroup("Filter and display", [
      ...filters.flatMap((filter) =>
        filter.values.map((v) => ({
          id: `filter-${filter.key}-${v.value}`,
          label: `${filter.name}: ${v.label}`,
          current: chosenOf(filter.key) === v.value,
          keywords: ["filter"],
          strict: true,
          kind: "soft" as const,
          run: () => set(filter.key, v.value),
        })),
      ),
      ...display.map((item) => ({ ...item, strict: true, kind: "soft" as const })),
    ]),
  ];
}

/** A round icon control of a list's header, 28 px, 44 px under a coarse pointer. */
export const headerIcon = "rounded-full text-muted-foreground";

/**
 * A round icon `Toggle` of a header, as `headerIcon` draws a button: 28 px, 44 px under a coarse
 * pointer.
 */
export const headerToggle = cn(headerIcon, "size-7 min-w-7 px-0 pointer-coarse:size-11");

/**
 * Each filter set, as a chip with its name and value, which clears it and returns focus to
 * Filter, `filterId`.
 */
export function FilterChips<K extends string>({
  filters,
  chosenOf,
  set,
  filterId,
}: {
  filters: ListFilter<K>[];
  chosenOf: (key: K) => string | undefined;
  set: (key: K, value: string | undefined) => void;
  filterId: string;
}) {
  return filters
    .filter((filter) => chosenOf(filter.key) !== undefined)
    .map((filter) => {
      const label = filter.values.find((v) => v.value === chosenOf(filter.key))?.label;
      return (
        <Badge
          key={filter.key}
          variant="outline"
          className="h-7 gap-1 rounded-full pr-0 pl-2.5 font-normal max-md:hidden"
        >
          <span className="text-muted-foreground">{filter.name}</span>
          {label}
          <Button
            variant="ghost"
            size="icon-xs"
            className="rounded-full"
            aria-label={`Clear ${filter.name.toLowerCase()}`}
            onClick={() => {
              set(filter.key, undefined);
              focusShown(document.getElementById(filterId));
            }}
          >
            <XIcon aria-hidden />
          </Button>
        </Badge>
      );
    });
}

/** Filter's menu: each filter a group of choices, Any first, and Clear filters once any is set. */
export function FilterMenu<K extends string>({
  id,
  filters,
  chosenOf,
  set,
  clear,
  any,
}: {
  id: string;
  filters: ListFilter<K>[];
  chosenOf: (key: K) => string | undefined;
  set: (key: K, value: string | undefined) => void;
  clear: () => void;
  /** Whether any filter is set. */
  any: boolean;
}) {
  return (
    <DropdownMenu>
      <KeyTip label="Filter" bound={FILTER_KEY}>
        <DropdownMenuTrigger
          render={
            <Button
              id={id}
              variant="ghost"
              size="icon-sm"
              touch
              aria-label={any ? "Filter, filters set" : "Filter"}
              className={headerIcon}
            />
          }
        >
          <ListFilterIcon aria-hidden />
        </DropdownMenuTrigger>
      </KeyTip>
      <DropdownMenuContent align="end" className="min-w-52">
        {filters.map((filter, index) => (
          <DropdownMenuRadioGroup
            key={filter.key}
            value={chosenOf(filter.key) ?? ANY}
            onValueChange={(value: string) => set(filter.key, value === ANY ? undefined : value)}
          >
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{filter.name}</DropdownMenuLabel>
            <DropdownMenuRadioItem value={ANY}>Any</DropdownMenuRadioItem>
            {filter.values.map((v) => (
              <DropdownMenuRadioItem key={v.value} value={v.value}>
                {v.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ))}
        {any && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={clear}>Clear filters</DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A choice of Display's beyond the order: its name, whether it is on, and what turns it over. */
export interface DisplayOption {
  label: string;
  checked: boolean;
  onToggle: () => void;
}

/**
 * Display, a round icon whose menu holds the list's Ordering, one of `orders`, then its `options`,
 * each a checkbox, as Linear's Display options do. `label` names the control with the order chosen.
 */
export function DisplayMenu<O extends string>({
  label,
  orders,
  order,
  onOrder,
  options = [],
  grouping,
}: {
  label: string;
  orders: { value: O; label: string }[];
  order: O;
  onOrder: (order: O) => void;
  options?: DisplayOption[];
  /** How the rows group, when the list offers a choice: My work by deadline or by what the checks found. */
  grouping?:
    | {
        values: { value: string; label: string }[];
        value: string;
        onGroup: (value: string) => void;
      }
    | undefined;
}) {
  return (
    <DropdownMenu>
      <Tip label="Display options">
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              touch
              aria-label={label}
              className={headerIcon}
            />
          }
        >
          <SlidersHorizontalIcon aria-hidden />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuRadioGroup value={order} onValueChange={(next: O) => onOrder(next)}>
          <DropdownMenuLabel>Ordering</DropdownMenuLabel>
          {orders.map((o) => (
            <DropdownMenuRadioItem key={o.value} value={o.value}>
              {o.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {grouping && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={grouping.value}
              onValueChange={(next: string) => grouping.onGroup(next)}
            >
              <DropdownMenuLabel>Grouping</DropdownMenuLabel>
              {grouping.values.map((g) => (
                <DropdownMenuRadioItem key={g.value} value={g.value}>
                  {g.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {options.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {options.map((option) => (
                <DropdownMenuCheckboxItem
                  key={option.label}
                  checked={option.checked}
                  onCheckedChange={option.onToggle}
                >
                  {option.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
