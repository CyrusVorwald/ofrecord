import { caseStates } from "@ofrecord/schemas/lists";
import type { QueryCondition } from "@ofrecord/schemas/query";
import { MAX_SLUG_LENGTH } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { ButtonGroup, ButtonGroupText } from "@ofrecord/ui/components/button-group";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from "@ofrecord/ui/components/combobox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { NativeSelect } from "@ofrecord/ui/components/native-select";
import { Popover, PopoverContent } from "@ofrecord/ui/components/popover";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ofrecord/ui/components/sheet";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ListFilterIcon, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { selectOptions } from "@/components/fields";
import { ConditionChips } from "@/components/query/condition-chips";
import { ConditionEditor } from "@/components/query/condition-editor";
import { fieldGroups, joined } from "@/components/query/field-menu";
import { bind, inGroup, useActions } from "@/lib/actions";
import {
  type CasesSearch,
  filterKeys,
  hasFilters,
  orders,
  SEARCH_MS,
  savedOnlyKeys,
  treeOf,
  withoutFilters,
  withTree,
} from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { caseStateLabels } from "@/lib/format";
import type { ListField } from "@/lib/query-fields";
import { useSession } from "@/lib/session";
import { actorDirectory, objectList, processList, recordOptions, records } from "@/lib/tables";
import { DisplayMenu, DisplayPanel, type DisplayProps } from "./display-menu";

type FilterKey = (typeof filterKeys)[number];
/**
 * One choice the Filter menu offers, and what choosing it does: a flat filter's value, a value of an
 * Attribute's closed set (value-first, as Linear's filter search finds values), or an Attribute,
 * which opens its condition's editor.
 */
type Option =
  | { key: FilterKey; label: string; patch: Partial<CasesSearch> }
  | { key: string; label: string; field: ListField; condition?: QueryCondition | undefined };
type Group = { key: string; name: string; items: Option[] };
/** A flat filter's group, whose choices the phone's sheet offers as a select. */
type FlatGroup = { key: FilterKey; name: string; items: Extract<Option, { patch: unknown }>[] };

const filterNames: Record<FilterKey, string> = {
  process_id: "Process",
  final_state: "State",
  assignee_actor_id: "Waiting on",
  overdue: "Overdue",
  delivery_failed: "Delivery failed",
  party_record_id: "Party",
};

/** A flat filter's option, as opposed to one of the case query's fields. */
const isFlat = (o: Option): o is Extract<Option, { patch: unknown }> => "patch" in o;

/**
 * The list's search and filters on Linear's pattern: a search field, one Filter control, and each
 * set filter as a chip with its own clear control; at the right, how the list is ordered and
 * grouped. On a phone the filters and the display open in a sheet. Every change is a new address,
 * so Back and Forward move through them.
 */
export function FilterBar({
  projectId,
  search,
  go,
  display,
  fields,
}: {
  projectId: string;
  search: CasesSearch;
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
  display: DisplayProps;
  fields: ListField[];
}) {
  const reader = useSession().actor.id;
  const { items: processRows } = useSuspenseQuery(processList(projectId)).data;
  const { items: actors } = useSuspenseQuery(actorDirectory).data;
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<ListField | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const parties = useParties(projectId, choosing, search.party_record_id);
  const set = (patch: Partial<CasesSearch>) => go({ ...search, ...patch });
  const unset = (key: keyof CasesSearch) => {
    const { [key]: _gone, ...rest } = search;
    go(rest);
  };
  const options: Group[] = useMemo(
    () => [
      {
        key: "process_id",
        name: filterNames.process_id,
        items: processRows.map((p) => ({
          key: "process_id",
          label: p.name,
          patch: { process_id: p.id },
        })),
      },
      {
        key: "final_state",
        name: filterNames.final_state,
        items: caseStates.map((s) => ({
          key: "final_state",
          label: caseStateLabels[s],
          patch: { final_state: s },
        })),
      },
      {
        key: "assignee_actor_id",
        name: filterNames.assignee_actor_id,
        items: [
          { key: "assignee_actor_id", label: "Me", patch: { assignee_actor_id: "me" } },
          ...actors
            .filter(
              (a) =>
                a.kind === "member" &&
                (a.id === search.assignee_actor_id || (!a.disabled_at && a.id !== reader)),
            )
            .map((a) => ({
              key: "assignee_actor_id" as const,
              label: a.display_name,
              patch: { assignee_actor_id: a.id },
            })),
        ],
      },
      {
        key: "overdue",
        name: filterNames.overdue,
        items: [{ key: "overdue", label: "Overdue", patch: { overdue: true } }],
      },
      {
        key: "delivery_failed",
        name: filterNames.delivery_failed,
        items: [
          { key: "delivery_failed", label: "Delivery failed", patch: { delivery_failed: true } },
        ],
      },
      ...(parties?.length
        ? [
            {
              key: "party_record_id",
              name: filterNames.party_record_id,
              items: parties.map(partyOption),
            },
          ]
        : []),
      ...fieldGroups(fields),
    ],
    [processRows, actors, reader, search.assignee_actor_id, parties, fields],
  );
  const flatOptions = options.flatMap((g) => g.items.filter(isFlat));
  /** Joins a condition to the list's filter. */
  const add = (condition: QueryCondition) =>
    go(withTree(search, joined(treeOf(search), condition)));
  const pick = (o: Option) => {
    if (isFlat(o)) set(o.patch);
    else if (o.condition) add(o.condition);
    else setEditing(o.field);
  };
  /** A set filter's name and value, said once where they are the same word. */
  const chipOf = (key: FilterKey) => {
    const value = flatOptions.find((o) => o.patch[key] === search[key])?.label ?? search[key];
    return value === filterNames[key] ? value : `${filterNames[key]}: ${value}`;
  };
  const setKeys = filterKeys.filter((key) => search[key] !== undefined);
  const savedOnly = savedOnlyKeys.some((key) => search[key] !== undefined);
  const clearAll = () => {
    go(withoutFilters(search));
    focusFilter();
  };
  useActions(
    useMemo(() => {
      const [processes, states] = options as [Group, Group];
      const choose = (
        label: string,
        current: boolean,
        patch: Partial<CasesSearch>,
        words: string[],
      ) => ({
        id: label,
        label,
        current,
        keywords: words,
        kind: "soft" as const,
        run: () => go({ ...search, ...patch }),
      });
      return inGroup("Filter and display", [
        ...[...states.items, ...processes.items]
          .filter(isFlat)
          .map((o) =>
            choose(`${filterNames[o.key]}: ${o.label}`, o.patch[o.key] === search[o.key], o.patch, [
              "filter",
            ]),
          ),
        ...(hasFilters(search)
          ? [
              {
                id: "clear",
                label: "Clear filters",
                keywords: ["filter"],
                kind: "soft" as const,
                run: () => go(withoutFilters(search)),
              },
            ]
          : []),
        ...orders.map((o) => ({
          id: `order:${o.words}`,
          label: `Order: ${o.words}`,
          current: display.display.sort === o.sort && display.display.direction === o.direction,
          keywords: ["sort", "display"],
          kind: "soft" as const,
          run: () => display.onChange({ sort: o.sort, direction: o.direction }),
        })),
      ]);
    }, [options, search, go, display]),
  );

  return (
    <div className="contents md:flex md:flex-wrap md:items-center md:gap-1 md:px-4 md:py-2">
      <SearchField
        value={search.q}
        onChange={(q, replace) =>
          q === undefined ? unset("q") : go({ ...search, q }, { replace })
        }
      />
      <div className="max-md:hidden">
        <Combobox
          items={options}
          value={null}
          onValueChange={(o: Option | null) => {
            if (o) pick(o);
          }}
          itemToStringLabel={(o: Option) => o.label}
          onOpenChange={setChoosing}
          autoHighlight
        >
          <ComboboxTrigger
            id="filter"
            aria-label="Filter"
            render={
              <Button
                ref={filterButton}
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
              />
            }
          >
            <ListFilterIcon aria-hidden />
            Filter
          </ComboboxTrigger>
          <ComboboxContent aria-label="Filter" className="w-64">
            <ComboboxInput showTrigger={false} placeholder="Filter by" aria-label="Filter by" />
            <ComboboxEmpty>No filter matches</ComboboxEmpty>
            <ComboboxList>
              {(group: Group) => (
                <ComboboxGroup key={group.key} items={group.items}>
                  <ComboboxLabel>{group.name}</ComboboxLabel>
                  <ComboboxCollection>
                    {(o: Option) => (
                      <ComboboxItem
                        key={o.label + JSON.stringify(isFlat(o) ? o.patch : (o.condition ?? o.key))}
                        value={o}
                      >
                        {o.label}
                      </ComboboxItem>
                    )}
                  </ComboboxCollection>
                </ComboboxGroup>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        {/* An Attribute's condition, edited beside the Filter control that offered it. */}
        <Popover open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
          <PopoverContent
            anchor={filterButton}
            align="start"
            aria-label="Filter"
            className="w-auto"
          >
            {editing && (
              <ConditionEditor
                field={editing}
                onApply={(condition) => {
                  setEditing(null);
                  add(condition);
                }}
                onCancel={() => setEditing(null)}
              />
            )}
          </PopoverContent>
        </Popover>
      </div>
      {setKeys.map((key) => (
        <Chip
          key={key}
          label={chipOf(key)}
          clear={`Clear ${filterNames[key].toLowerCase()}`}
          onClear={() => {
            unset(key);
            focusFilter();
          }}
        />
      ))}
      {savedOnly && <Chip label="More filters in this view" />}
      <ConditionChips
        tree={search.filter}
        fieldOf={(key) => fields.find((f) => f.key === key)}
        label={(id) => actors.find((a) => a.id === id)?.display_name ?? id}
        onChange={(rest) => {
          const { filter: _gone, ...others } = search;
          go(rest ? { ...others, filter: rest } : others);
          focusFilter();
        }}
      />
      {hasFilters(search) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAll}
          className="text-muted-foreground max-md:hidden"
        >
          Clear filters
        </Button>
      )}
      <DisplayMenu {...display} />
      <FilterSheet
        search={search}
        display={display}
        options={options.filter((g) => g.items.every(isFlat)) as FlatGroup[]}
        count={setKeys.length + (savedOnly ? 1 : 0)}
        set={set}
        unset={unset}
        clearAll={clearAll}
        onOpenChange={setChoosing}
      />
    </div>
  );
}

const partyOption = (r: { id: string; title: string | null }): Option => ({
  key: "party_record_id",
  label: r.title ?? "Party",
  patch: { party_record_id: r.id },
});

/**
 * The Organization's Parties, the records of the built-in Party object, read while the Filter menu
 * or the phone's sheet is open, not on every visit; until then the one chosen, which names its chip.
 */
function useParties(projectId: string, choosing: boolean, chosen: string | undefined) {
  const party = useQuery({ ...objectList(projectId), enabled: choosing }).data?.items.find(
    (o) => o.is_builtin && o.slug === "party",
  );
  const all = useQuery({
    ...records.listOptions({ object_id: party?.id ?? "", limit: 200 }),
    enabled: choosing && party !== undefined,
  }).data?.items;
  const one = useQuery({ ...recordOptions(chosen ?? ""), enabled: chosen !== undefined && !all });
  return all ?? one.data?.items;
}

/** Puts focus on the Filter control shown, the bar's or the phone's sheet's, where a cleared filter leaves the reader. */
export const focusFilter = () =>
  focusShown(
    ["filter", "filter-sheet"]
      .map((id) => document.getElementById(id))
      .find((e) => e?.checkVisibility()),
  );

/** A set filter: its name and value, and a control that clears it; a View's own is only named. */
function Chip({ label, clear, onClear }: { label: string; clear?: string; onClear?: () => void }) {
  return (
    <ButtonGroup className="max-w-64 shrink-0 max-md:hidden">
      <ButtonGroupText className="min-w-0 text-xs font-normal">
        <span className="truncate">{label}</span>
      </ButtonGroupText>
      {onClear && (
        <Button variant="outline" size="icon-sm" aria-label={clear} onClick={onClear}>
          <XIcon aria-hidden />
        </Button>
      )}
    </ButtonGroup>
  );
}

const SEARCH_KEY = bind("/");

/**
 * The search, bound to `q` a moment after the last key; "/" focuses it from anywhere but a field,
 * a dialog, or a menu, and Escape clears it. On a phone it sits behind an icon until it holds a search.
 */
function SearchField({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (q: string | undefined, replace: boolean) => void;
}) {
  const [text, setText] = useState(value ?? "");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(value);
  const emit = useEffectEvent(onChange);
  // Back and Forward, or clearing from elsewhere, set the field to the address.
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(value ?? "");
    }
  }, [value]);
  useEffect(() => {
    const q = text.trim() || undefined;
    if (q === sent.current) return;
    const timer = setTimeout(() => {
      // A search typed on top of another replaces it in the history.
      emit(q, sent.current !== undefined && q !== undefined);
      sent.current = q;
    }, SEARCH_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const reach = () => {
    setOpen(true);
    requestAnimationFrame(() => input.current?.focus());
  };
  useActions([
    {
      id: "search",
      label: "Search cases",
      key: SEARCH_KEY,
      scope: "page",
      kind: "focus",
      run: reach,
    },
  ]);
  const shown = open || text !== "";
  return (
    <>
      {!shown && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Search"
          onClick={reach}
          className="size-11 md:hidden"
        >
          <SearchIcon aria-hidden />
        </Button>
      )}
      <InputGroup
        className={shown ? "w-full max-md:order-last max-md:h-11 md:w-60" : "w-60 max-md:hidden"}
      >
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          role="searchbox"
          aria-label="Search cases"
          aria-keyshortcuts={SEARCH_KEY.aria}
          placeholder="Search cases"
          maxLength={MAX_SLUG_LENGTH}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            setText("");
            if (sent.current !== undefined) {
              sent.current = undefined;
              onChange(undefined, false);
            }
          }}
          onBlur={() => setOpen(false)}
          data-touch
        />
        <InputGroupAddon align="inline-end" className="max-md:hidden">
          <Kbd aria-hidden>/</Kbd>
        </InputGroupAddon>
      </InputGroup>
    </>
  );
}

/** The phone's filters and display, a select each, in a sheet the Filter button opens. */
function FilterSheet({
  search,
  display,
  options,
  count,
  set,
  unset,
  clearAll,
  onOpenChange,
}: {
  search: CasesSearch;
  display: DisplayProps;
  options: FlatGroup[];
  count: number;
  set: (patch: Partial<CasesSearch>) => void;
  unset: (key: keyof CasesSearch) => void;
  clearAll: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const select = (
    label: string,
    value: string,
    choices: { value: string; label: string }[],
    onChange: (value: string) => void,
  ): ReactNode => (
    <Field key={label}>
      <FieldLabel htmlFor={`sheet-${label}`}>{label}</FieldLabel>
      <NativeSelect
        id={`sheet-${label}`}
        size="touch"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {selectOptions(choices.map((choice) => [choice.value, choice.label]))}
      </NativeSelect>
    </Field>
  );
  return (
    <Sheet onOpenChange={onOpenChange}>
      <SheetTrigger
        id="filter-sheet"
        render={<Button variant="outline" size="touch" className="md:hidden" />}
      >
        <ListFilterIcon aria-hidden />
        Filter
        {count > 0 && <span className="text-muted-foreground tabular-nums">{count}</span>}
      </SheetTrigger>
      {/* Done closes it, so it has no close button of its own. */}
      <SheetContent side="bottom" showCloseButton={false} className="max-h-svh overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Filter and display</SheetTitle>
        </SheetHeader>
        <div className="flex flex-col gap-4 px-4">
          {options.map((group) => {
            const chosen = group.items.findIndex((o) => o.patch[group.key] === search[group.key]);
            return select(
              group.name,
              String(chosen),
              [
                { value: "-1", label: "Any" },
                ...group.items.map((o, index) => ({ value: String(index), label: o.label })),
              ],
              (value) => {
                const option = group.items[Number(value)];
                if (option) set(option.patch);
                else unset(group.key);
              },
            );
          })}
          <DisplayPanel {...display} />
        </div>
        <SheetFooter className="flex-row">
          {count > 0 && (
            <Button variant="ghost" size="touch" onClick={clearAll}>
              Clear filters
            </Button>
          )}
          <SheetClose render={<Button size="touch" className="ml-auto" />}>Done</SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
