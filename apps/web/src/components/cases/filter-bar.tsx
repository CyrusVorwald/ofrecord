import { caseGroups, caseStates } from "@ofrecord/schemas/lists";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { NativeSelect } from "@ofrecord/ui/components/native-select";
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
import { ListFilterIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { selectOptions } from "@/components/fields";
import { usePaletteGroups } from "@/components/shell/command-palette";
import {
  type CasesSearch,
  filterKeys,
  hasFilters,
  orderOf,
  orders,
  SEARCH_MS,
  savedOnlyKeys,
  withoutFilters,
} from "@/lib/case-list";
import { focusShown } from "@/lib/focus";
import { caseStateLabels } from "@/lib/format";
import { useSession } from "@/lib/session";
import { actorDirectory, objectList, processList, recordOptions, records } from "@/lib/tables";

type FilterKey = (typeof filterKeys)[number];
/** One value a filter can take, as the Filter menu offers it, and the change choosing it makes. */
type Option = { key: FilterKey; label: string; patch: Partial<CasesSearch> };
type Group = { key: FilterKey; items: Option[] };

const filterNames: Record<FilterKey, string> = {
  process_id: "Process",
  final_state: "State",
  assignee_actor_id: "Waiting on",
  overdue: "Overdue",
  party_record_id: "Party",
};
const groupNames: Record<(typeof caseGroups)[number], string> = {
  none: "No grouping",
  process: "By process",
  final_state: "By state",
};
const setOrder = (set: (patch: Partial<CasesSearch>) => void, words: string) => {
  const chosen = orders.find((o) => o.words === words);
  if (chosen) set({ sort: chosen.sort, direction: chosen.direction });
};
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
}: {
  projectId: string;
  search: CasesSearch;
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
}) {
  const reader = useSession().actor.id;
  const { items: processRows } = useSuspenseQuery(processList(projectId)).data;
  const { items: actors } = useSuspenseQuery(actorDirectory).data;
  const [choosing, setChoosing] = useState(false);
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
        items: processRows.map((p) => ({
          key: "process_id",
          label: p.name,
          patch: { process_id: p.id },
        })),
      },
      {
        key: "final_state",
        items: caseStates.map((s) => ({
          key: "final_state",
          label: caseStateLabels[s],
          patch: { final_state: s },
        })),
      },
      {
        key: "assignee_actor_id",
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
        items: [{ key: "overdue", label: "Overdue", patch: { overdue: true } }],
      },
      ...(parties?.length
        ? [{ key: "party_record_id" as const, items: parties.map(partyOption) }]
        : []),
    ],
    [processRows, actors, reader, search.assignee_actor_id, parties],
  );
  /** A set filter's name and value, said once where they are the same word. */
  const chipOf = (key: FilterKey) => {
    const value =
      options.flatMap((group) => group.items).find((o) => o.patch[key] === search[key])?.label ??
      search[key];
    return value === filterNames[key] ? value : `${filterNames[key]}: ${value}`;
  };
  const setKeys = filterKeys.filter((key) => search[key] !== undefined);
  const savedOnly = savedOnlyKeys.some((key) => search[key] !== undefined);
  const clearAll = () => {
    go(withoutFilters(search));
    focusFilter();
  };
  usePaletteGroups(
    useMemo(() => {
      const [processes, states] = options;
      const choose = (
        label: string,
        current: boolean,
        patch: Partial<CasesSearch>,
        words: string[],
      ) => ({
        value: label,
        label,
        current,
        keywords: words,
        run: () => go({ ...search, ...patch }),
      });
      const order = orderOf(search);
      return [
        {
          value: "Filter and display",
          items: [
            ...[...(states?.items ?? []), ...(processes?.items ?? [])].map((o) =>
              choose(
                `${filterNames[o.key]}: ${o.label}`,
                o.patch[o.key] === search[o.key],
                o.patch,
                ["filter"],
              ),
            ),
            ...(hasFilters(search)
              ? [
                  {
                    value: "clear",
                    label: "Clear filters",
                    keywords: ["filter"],
                    run: () => go(withoutFilters(search)),
                  },
                ]
              : []),
            ...orders.map((o) =>
              choose(`Order: ${o.words}`, o === order, { sort: o.sort, direction: o.direction }, [
                "sort",
                "display",
              ]),
            ),
            ...caseGroups.map((group) =>
              choose(
                group === "none" ? groupNames.none : `Group ${groupNames[group].toLowerCase()}`,
                (search.group ?? "none") === group,
                { group },
                ["grouping", "display"],
              ),
            ),
          ],
        },
      ];
    }, [options, search, go]),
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
            if (o) set(o.patch);
          }}
          itemToStringLabel={(o: Option) => o.label}
          onOpenChange={setChoosing}
          autoHighlight
        >
          <ComboboxTrigger
            id="filter"
            aria-label="Filter"
            render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}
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
                  <ComboboxLabel>{filterNames[group.key]}</ComboboxLabel>
                  <ComboboxCollection>
                    {(o: Option) => (
                      <ComboboxItem key={o.label + JSON.stringify(o.patch)} value={o}>
                        {o.label}
                      </ComboboxItem>
                    )}
                  </ComboboxCollection>
                </ComboboxGroup>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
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
      <DisplayMenu search={search} set={set} />
      <FilterSheet
        search={search}
        options={options}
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

/**
 * The search, bound to `q` a moment after the last key; "/" focuses it from anywhere but a field,
 * and Escape clears it. On a phone it sits behind an icon until it holds a search.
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
  useEffect(() => {
    const focusOnSlash = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      // Not while a field has the key, nor from inside a dialog, which keeps focus to itself.
      const elsewhere =
        target?.isContentEditable || target?.closest('input, textarea, select, [role="dialog"]');
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || elsewhere) return;
      event.preventDefault();
      reach();
    };
    document.addEventListener("keydown", focusOnSlash);
    return () => document.removeEventListener("keydown", focusOnSlash);
  }, []);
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

/** How the list is ordered and grouped; its button says the order. */
function DisplayMenu({
  search,
  set,
}: {
  search: CasesSearch;
  set: (patch: Partial<CasesSearch>) => void;
}) {
  const order = orderOf(search);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground max-md:hidden"
          />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
        Display · {order.words}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuRadioGroup
          value={order.words}
          onValueChange={(words: string) => setOrder(set, words)}
        >
          <DropdownMenuLabel>Order</DropdownMenuLabel>
          {orders.map((o) => (
            <DropdownMenuRadioItem key={o.words} value={o.words}>
              {o.words}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={search.group ?? "none"}
          onValueChange={(group: (typeof caseGroups)[number]) => set({ group })}
        >
          <DropdownMenuLabel>Grouping</DropdownMenuLabel>
          {caseGroups.map((group) => (
            <DropdownMenuRadioItem key={group} value={group}>
              {groupNames[group]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The phone's filters and display, a select each, in a sheet the Filter button opens. */
function FilterSheet({
  search,
  options,
  count,
  set,
  unset,
  clearAll,
  onOpenChange,
}: {
  search: CasesSearch;
  options: Group[];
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
  const order = orderOf(search);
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
              filterNames[group.key],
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
          {select(
            "Order",
            order.words,
            orders.map((o) => ({ value: o.words, label: o.words })),
            (words) => setOrder(set, words),
          )}
          {select(
            "Grouping",
            search.group ?? "none",
            caseGroups.map((group) => ({ value: group, label: groupNames[group] })),
            (group) => set({ group: group as (typeof caseGroups)[number] }),
          )}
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
