import { caseStates } from "@ofrecord/schemas/lists";
import {
  builtInField,
  builtInFields,
  conditionsOf,
  isCondition,
  type QueryCondition,
  type QueryField,
  roleOfValue,
  roleValue,
} from "@ofrecord/schemas/query";
import { conditionWords } from "@ofrecord/schemas/query-check";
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
import { NativeSelect } from "@ofrecord/ui/components/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@ofrecord/ui/components/sheet";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ChartColumnIcon, ListFilterIcon, XIcon } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { selectOptions } from "@/components/fields";
import { AdvancedFilter } from "@/components/query/advanced-filter";
import { ConditionChips } from "@/components/query/condition-chips";
import {
  ConditionEditor,
  Counted,
  countWords,
  useValueFocus,
} from "@/components/query/condition-editor";
import { fieldGroups, joined } from "@/components/query/field-menu";
import { SearchField } from "@/components/search-field";
import { bind, inGroup, useActions } from "@/lib/actions";
import { apiFetch } from "@/lib/api";
import {
  type CasesSearch,
  filterKeys,
  listDefaults,
  listInput,
  orders,
  sameList,
  savedOnlyKeys,
  treeOf,
  withTree,
} from "@/lib/case-list";
import { partsOf } from "@/lib/filter-groups";
import { focusShown } from "@/lib/focus";
import { caseStateLabels } from "@/lib/format";
import { drillWords } from "@/lib/insights";
import { keys } from "@/lib/keys";
import { type ListField, useProcessDefinitions } from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { useSession } from "@/lib/session";
import { actorDirectory, objectList, processList, recordOptions, records } from "@/lib/tables";
import { type CountedField, useValueCounts } from "@/lib/value-counts";
import { DISPLAY_KEY, DisplayMenu, DisplayPanel, type DisplayProps } from "./display-menu";

type FilterKey = (typeof filterKeys)[number];
/**
 * One choice the Filter menu offers, and what choosing it does: a flat filter's value, a value of an
 * Attribute's closed set (value-first, as Linear's filter search finds values), or an Attribute,
 * which opens its condition's editor.
 */
type Option =
  | { key: FilterKey; label: string; patch: Partial<CasesSearch> }
  | { key: string; label: string; field: ListField; condition?: QueryCondition | undefined }
  | { key: "advanced"; label: string };
type Group = { key: string; name: string; items: Option[] };
/** A flat filter's group, whose choices the phone's sheet offers as a select. */
type FlatGroup = { key: FilterKey; name: string; items: Extract<Option, { patch: unknown }>[] };

const filterNames: Record<FilterKey, string> = {
  process_id: "Process",
  final_state: "State",
  assignee_actor_id: "Waiting on",
  // A Role's pool is a value of Waiting on (RL-4), its own condition.
  waiting_on_role: "Waiting on",
  // "No one" is the last value of Waiting on (CL-1), its own condition.
  no_one_able: "Waiting on",
  started_by: "Started by",
  following: "Following",
  overdue: "Overdue",
  delivery_failed: "Delivery failed",
  party_record_id: "Party",
};

/** A flat filter's option, as opposed to one of the case query's fields. */
const isFlat = (o: Option): o is Extract<Option, { patch: unknown }> => "patch" in o;

/** The case query's field each flat filter names. */
const flatField: Record<FilterKey, string> = {
  process_id: "process",
  final_state: "state",
  assignee_actor_id: "waiting_on",
  waiting_on_role: "waiting_on",
  no_one_able: "no_one_able",
  started_by: "started_by",
  following: "following",
  overdue: "overdue",
  delivery_failed: "delivery_failed",
  party_record_id: "party",
};

/** The field and value an option's count is read by, where it names one value. */
function countedOf(o: Option): [string, string] | null {
  if (isFlat(o))
    return [
      flatField[o.key],
      o.key === "waiting_on_role" ? roleValue(String(o.patch[o.key])) : String(o.patch[o.key]),
    ];
  if ("condition" in o && o.condition && Array.isArray(o.condition.value))
    return [o.condition.field, String(o.condition.value[0])];
  return null;
}

/** The fields the menu counts the values of, each once, a group's values by the field each names. */
const countedFields = (groups: Group[]): CountedField[] => {
  const byField = new Map<string, string[]>();
  for (const group of groups)
    for (const o of group.items) {
      const [field, value] = countedOf(o) ?? [];
      if (field && value) byField.set(field, [...(byField.get(field) ?? []), value]);
    }
  return [...byField].map(([field, values]) => ({ field, values }));
};

/** The key that opens Filter, as Linear's F does. */
const FILTER_KEY = bind("f");

/**
 * The list's search and filters on Linear's pattern: a search field, one Filter control, and each
 * set filter as a chip with its own clear control; at the right, how the list is ordered and
 * grouped. On a phone the filters and the display open in a sheet. Every change is a new address,
 * so Back and Forward move through them.
 */
export function FilterBar({
  projectId,
  search,
  cleared,
  go,
  display,
  fields,
  menu,
  onWords,
}: {
  projectId: string;
  search: CasesSearch;
  /** The list Clear filters goes back to: the View's own filter, or none for All. */
  cleared: CasesSearch;
  go: (next: CasesSearch, options?: { replace?: boolean }) => void;
  display: DisplayProps;
  fields: ListField[];
  /** The list's own menu, at the toolbar's end beside Display (wave 7, RL-1). */
  menu?: ReactNode;
  /** Told what the filter adds to the View's, in words, as they change: a new View's draft name. */
  onWords?: (phrases: string[]) => void;
}) {
  const reader = useSession().actor.id;
  const { items: processRows } = useSuspenseQuery(processList(projectId)).data;
  const { items: actors } = useSuspenseQuery(actorDirectory).data;
  const [choosing, setChoosing] = useState(false);
  const [editing, setEditing] = useState<ListField | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const valueFocus = useValueFocus();
  const parties = useParties(projectId, choosing || advanced, search.party_record_id);
  // Read once the person reaches for Filter, before the menu opens (review N9).
  const [reaching, setReaching] = useState(false);
  const roles = useAskedRoles(projectId, search, reaching || choosing, search.waiting_on_role);
  const when = useQueryWhen();
  const drillLabel = useDrillLabel(projectId, search.drill, fields, processRows, actors);
  const { strip, hiddenChips, measureStrip } = useChipStrip();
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
        // One value at a time: a person, a Role's pool (RL-4), or no one.
        items: [
          ...personOptions(actors, reader, "assignee_actor_id", search.assignee_actor_id).map(
            (o) => ({
              ...o,
              patch: { ...o.patch, waiting_on_role: undefined, no_one_able: undefined },
            }),
          ),
          ...roles.map((role) => ({
            key: "waiting_on_role" as const,
            label: `${role} role`,
            patch: { waiting_on_role: role, assignee_actor_id: undefined, no_one_able: undefined },
          })),
          {
            key: "no_one_able",
            label: "No one",
            patch: { no_one_able: true, assignee_actor_id: undefined, waiting_on_role: undefined },
          },
        ],
      },
      {
        key: "started_by",
        name: filterNames.started_by,
        items: personOptions(actors, reader, "started_by", search.started_by),
      },
      {
        key: "following",
        name: filterNames.following,
        items: [{ key: "following", label: "Following", patch: { following: true } }],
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
      {
        key: "advanced",
        name: "Group conditions",
        items: [{ key: "advanced", label: "Advanced filter…" }],
      },
    ],
    [
      processRows,
      actors,
      reader,
      search.assignee_actor_id,
      search.started_by,
      roles,
      parties,
      fields,
    ],
  );
  const flatOptions = options.flatMap((g) => g.items.filter(isFlat));
  const countOf = useValueCounts(
    projectId,
    search,
    display.display,
    useMemo(() => countedFields(options), [options]),
    choosing,
  );
  const countOfOption = (o: Option) => {
    const at = countedOf(o);
    return at ? countOf(at[0], at[1]) : undefined;
  };
  const tree = treeOf(search);
  const advancedFields = useAdvancedFields(fields, tree, {
    processes: processRows,
    parties: parties ?? [],
  });
  /** Joins a condition to the list's filter. */
  const add = (condition: QueryCondition) =>
    go(withTree(search, joined(treeOf(search), condition)));
  const pick = (o: Option) => {
    if (isFlat(o)) set(o.patch);
    else if (!("field" in o)) setAdvanced(true);
    else if (o.condition) add(o.condition);
    else setEditing(o.field);
  };
  /** A set filter's name and value, said once where they are the same word. */
  const chipOf = (key: FilterKey) => {
    const value = flatOptions.find((o) => o.patch[key] === search[key])?.label ?? search[key];
    return value === filterNames[key] ? value : `${filterNames[key]}: ${value}`;
  };
  const setKeys = filterKeys.filter((key) => search[key] !== undefined);
  useAddedWords(
    [
      ...setKeys
        .filter((key) => search[key] !== cleared[key])
        // "Waiting on Ada Approver"; a state alone by its name, "Approved".
        .map((key) =>
          key === "final_state" ? chipOf(key).replace(/^.*: /, "") : chipOf(key).replace(": ", " "),
        ),
      ...addedConditions(search, cleared, fields, actors, when),
    ],
    onWords,
  );
  const savedOnly = savedOnlyKeys.some((key) => search[key] !== undefined);
  // Back to the View's own filter, which forgets the reader's (src/lib/filter-memory.ts).
  // A bar of Insights pressed is a filter too: Clear filters shows for it and takes it away (N12, R2-10).
  const changed = !sameList(search, cleared) || search.drill !== undefined;
  const clear = () => {
    const { drill: _drilled, ...rest } = search;
    go(withTree(rest, treeOf(cleared)));
  };
  const clearAll = () => {
    clear();
    focusFilter();
  };
  // useActions keeps whatever it is given each render, so the list needs no memo (web.md, E-16).
  useActions(
    (() => {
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
        ...(changed
          ? [
              {
                id: "clear",
                label: "Clear filters",
                keywords: ["filter"],
                kind: "soft" as const,
                run: clear,
              },
            ]
          : []),
        {
          id: "advanced-filter",
          label: "Advanced filter",
          keywords: ["filter", "group", "or"],
          kind: "soft" as const,
          opens: true,
          run: () => setAdvanced(true),
        },
        ...orders.map((o) => ({
          id: `order:${o.words}`,
          label: `Order: ${o.words}`,
          current: display.display.sort === o.sort && display.display.direction === o.direction,
          keywords: ["sort", "display"],
          kind: "soft" as const,
          run: () => display.onChange({ sort: o.sort, direction: o.direction }),
        })),
      ]);
    })(),
  );
  const [showing, setShowing] = useState(false);
  useActions([
    {
      id: "display",
      label: "Show display options",
      keywords: ["display", "group", "order", "columns"],
      key: DISPLAY_KEY,
      scope: "page",
      kind: "focus",
      opens: true,
      // On a phone the display is the sheet's.
      run: () => {
        if (document.getElementById("display")?.checkVisibility()) setShowing((open) => !open);
        else document.getElementById("filter-sheet")?.click();
      },
    },
    {
      id: "filter",
      label: "Filter",
      key: FILTER_KEY,
      scope: "page",
      kind: "focus",
      opens: true,
      run: () => {
        // The roles are read from the key's press, as from a hover or focus (review R2-7).
        setReaching(true);
        ["filter", "filter-sheet"]
          .map((id) => document.getElementById(id))
          .find((e) => e?.checkVisibility())
          ?.click();
      },
    },
  ]);

  // Every chip but the drill's: in the row, and again in "+N"'s list when some are out of view.
  const chips = (
    <>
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
        onAdvanced={() => setAdvanced(true)}
      />
    </>
  );
  return (
    <div className="contents md:flex md:items-center md:gap-1 md:px-4 md:py-2">
      <SearchField
        value={search.q}
        placeholder="Search cases, parties, people"
        onChange={(q, replace) =>
          q === undefined ? unset("q") : go({ ...search, q }, { replace })
        }
      />
      <div className="shrink-0 max-md:hidden">
        <Combobox
          items={options}
          value={null}
          onValueChange={(o: Option | null) => {
            if (o) pick(o);
          }}
          itemToStringLabel={(o: Option) => o.label}
          onOpenChange={(open) => {
            setChoosing(open);
            // Read again on the next reach, not on every change of the list meanwhile (R2-7).
            if (!open) setReaching(false);
          }}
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
                onPointerEnter={() => setReaching(true)}
                onFocus={() => setReaching(true)}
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
                        key={
                          o.label +
                          JSON.stringify(
                            isFlat(o) ? o.patch : "condition" in o ? o.condition : o.key,
                          )
                        }
                        value={o}
                        aria-description={countWords(countOfOption(o))}
                      >
                        <span className="truncate">{o.label}</span>
                        <Counted n={countOfOption(o)} />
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
            initialFocus={valueFocus.initialFocus}
            anchor={filterButton}
            align="start"
            aria-label="Filter"
            className="w-auto"
          >
            {editing && (
              <ConditionEditor
                formRef={valueFocus.form}
                field={editing}
                onApply={(condition) => {
                  setEditing(null);
                  add(condition);
                }}
                onCancel={() => setEditing(null)}
                counts={(value: string) => countOf(editing.key, value)}
              />
            )}
          </PopoverContent>
        </Popover>
      </div>
      {search.drill && (
        // A bar of Insights pressed (RL-11), pinned before the row at its full width, so its
        // clear is never cut (review R2-2).
        <Chip
          label={drillLabel}
          from="from Insights"
          clear="Clear the insight's filter"
          onClear={() => {
            unset("drill");
            focusFilter();
          }}
        />
      )}
      {/*
       * The other chips on one row of their own, which scrolls sideways when they do not fit, so
       * the toolbar never wraps and the list never moves as one is added (review S7; RL-13's
       * strip). It keeps room for a chip while the search box gives way first, its end fades, and
       * the chips out of view leave the tab order for "+N", which opens them all (R2-2, R3-3).
       */}
      <div
        ref={strip}
        onScroll={measureStrip}
        className={cn(
          "contents md:flex md:min-w-0 md:grow md:basis-48 md:items-center md:gap-1 md:overflow-x-auto md:py-0.5",
          hiddenChips > 0 && "md:mask-r-from-80%",
        )}
      >
        {chips}
      </div>
      {hiddenChips > 0 && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 text-muted-foreground tabular-nums max-md:hidden"
                aria-label={`${hiddenChips} more ${hiddenChips === 1 ? "filter" : "filters"}`}
              />
            }
          >
            +{hiddenChips}
          </PopoverTrigger>
          <PopoverContent align="end" aria-label="Filters" className="w-auto max-w-96">
            <div className="flex flex-col items-start gap-1">{chips}</div>
          </PopoverContent>
        </Popover>
      )}
      {changed && (
        // Outside the row, so it shows however many chips the row holds (review R3-3).
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAll}
          className="shrink-0 text-muted-foreground max-md:hidden"
        >
          Clear filters
        </Button>
      )}
      <AdvancedFilter
        open={advanced}
        tree={tree}
        fields={advancedFields}
        onOpenChange={setAdvanced}
        onApply={(next) => go(withTree(search, next))}
      />
      <DisplayMenu {...display} open={showing} onOpenChange={setShowing} />
      <FilterSheet
        search={search}
        display={display}
        options={options.filter((g) => g.items.every(isFlat)) as FlatGroup[]}
        count={setKeys.length + (savedOnly ? 1 : 0) + (search.drill ? 1 : 0)}
        changed={changed}
        set={set}
        clearAll={clearAll}
        onAdvanced={() => setAdvanced(true)}
        onOpenChange={setChoosing}
        drill={search.drill ? drillLabel : undefined}
        onClearDrill={() => unset("drill")}
      />
      {menu}
    </div>
  );
}

/**
 * The fields the Advanced filter offers: the flat filters' as the case query names them, with the
 * values the menu knows, then the list's own, and any other built-in field the filter already names.
 */
function useAdvancedFields(
  fields: ListField[],
  tree: ReturnType<typeof treeOf>,
  known: {
    processes: { id: string; name: string }[];
    parties: { id: string; title: string | null }[];
  },
): ListField[] {
  // The fields the filter names, as one key, so the memo reads them again only when they change.
  const usedKey = tree
    ? conditionsOf(tree)
        .map((c) => c.field)
        .join()
    : "";
  return useMemo(() => {
    const used = usedKey.split(",");
    const named = (key: string, extra: Partial<ListField> = {}): ListField => ({
      ...(builtInField("cases", key) as QueryField),
      ...extra,
    });
    const base = [
      named("process", { options: known.processes.map((p) => ({ id: p.id, label: p.name })) }),
      named("state", { options: caseStates.map((s) => ({ id: s, label: caseStateLabels[s] })) }),
      named("waiting_on"),
      named("no_one_able"),
      named("started_by"),
      named("following"),
      named("overdue"),
      named("delivery_failed"),
      named("party", {
        options: known.parties.map((r) => ({ id: r.id, label: r.title ?? "Party" })),
      }),
      ...fields,
    ];
    const extra = builtInFields.cases.filter(
      (f) => used.includes(f.key) && !base.some((b) => b.key === f.key),
    );
    return [...base, ...extra];
  }, [fields, known.processes, known.parties, usedKey]);
}

/** Me, then each enabled member but the reader, and the one chosen, as a person filter's values. */
function personOptions(
  actors: readonly { id: string; kind: string; display_name: string; disabled_at: string | null }[],
  reader: string,
  key: "assignee_actor_id" | "started_by",
  chosen: string | undefined,
) {
  return [
    { key, label: "Me", patch: { [key]: "me" } },
    ...actors
      .filter(
        (a) => a.kind === "member" && (a.id === chosen || (!a.disabled_at && a.id !== reader)),
      )
      .map((a) => ({ key, label: a.display_name, patch: { [key]: a.id } })),
  ];
}

/**
 * The Roles whose pools the list's cases wait on, by name, each once, as Waiting on's values after
 * the people (wave 7, RL-4; review N9): read from the list's own grouping by whom a case waits on,
 * its other filters kept but its search, so a pool of an older process version with open cases is
 * offered too; read as the person reaches for Filter, with the one chosen, which names its chip.
 */
function useAskedRoles(
  projectId: string,
  search: CasesSearch,
  enabled: boolean,
  chosen: string | undefined,
) {
  const {
    assignee_actor_id: _person,
    waiting_on_role: _role,
    no_one_able: _noOne,
    q: _search,
    ...others
  } = search;
  // The list's other filters without its search, which the roles need not follow and which
  // would make the read as slow as a search across the project.
  const input = listInput(
    projectId,
    { ...others, limit: 1 },
    { ...listDefaults, group: "waiting_on" },
  );
  const totals = useQuery({
    queryKey: keys.waitingOnRoles(input as Record<string, unknown>),
    queryFn: ({ signal }) => apiFetch("list-cases", input, { signal }),
    enabled,
    staleTime: 60_000,
  }).data?.group_totals;
  return useMemo(() => {
    const named = new Set<string>();
    for (const g of totals ?? []) {
      const role = roleOfValue(g.key);
      if (role !== null) named.add(role);
    }
    if (chosen) named.add(chosen);
    return [...named].sort((a, b) => a.localeCompare(b));
  }, [totals, chosen]);
}

/**
 * The chip row's overflow (review R2-2): how many chips lie wholly or partly past its visible end,
 * measured as it resizes, scrolls, or its chips change.
 */
function useChipStrip() {
  const strip = useRef<HTMLDivElement>(null);
  const [hiddenChips, setHidden] = useState(0);
  const measureStrip = useCallback(() => {
    const row = strip.current;
    if (!row) return;
    const end = row.getBoundingClientRect().right;
    let past = 0;
    for (const chip of row.children) {
      // A chip out of view leaves the tab order, so focus never lands where it cannot be seen;
      // "+N" opens it (review R3-3).
      const hidden = chip.getBoundingClientRect().right > end + 1;
      chip.toggleAttribute("inert", hidden);
      if (hidden) past += 1;
    }
    setHidden(past);
  }, []);
  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    const watch = new ResizeObserver(measureStrip);
    watch.observe(row);
    const changes = new MutationObserver(measureStrip);
    changes.observe(row, { childList: true, subtree: true });
    measureStrip();
    return () => {
      watch.disconnect();
      changes.disconnect();
    };
  }, [measureStrip]);
  return { strip, hiddenChips, measureStrip };
}

/**
 * A bar of Insights' condition said as its chip says it, from the condition alone (review S3):
 * each value by the name the list knows it by, a process's, a stage's or requirement's, a
 * person's, a state's, or an Attribute's option; read only while a drill is set.
 */
function useDrillLabel(
  projectId: string,
  drill: QueryCondition | undefined,
  fields: ListField[],
  processes: readonly { id: string; name: string }[],
  actors: readonly { id: string; display_name: string }[],
): string {
  const { definitions } = useProcessDefinitions(projectId, drill !== undefined);
  if (!drill) return "";
  const parts = new Map<string, string>();
  for (const d of definitions)
    for (const p of [...(d.stages ?? []), ...d.requirements, ...(d.milestones ?? [])])
      if (!parts.has(p.id)) parts.set(p.id, p.name);
  const fieldOf = (key: string) => fields.find((f) => f.key === key) ?? builtInField("cases", key);
  const label = (v: string) =>
    parts.get(v) ??
    processes.find((p) => p.id === v)?.name ??
    actors.find((a) => a.id === v)?.display_name ??
    caseStateLabels[v as keyof typeof caseStateLabels] ??
    fields.flatMap((f) => f.options ?? []).find((o) => o.id === v)?.label ??
    v;
  return drillWords(drill, fieldOf, label);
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
function Chip({
  label,
  from,
  clear,
  onClear,
}: {
  label: string;
  /** Where a chip came from, said by an icon and heard in words: Insights' (review S7). */
  from?: string;
  clear?: string;
  onClear?: () => void;
}) {
  return (
    // The drill's chip gives way after the search box, its words cut before its clear (R3-3).
    <ButtonGroup className={cn("max-w-64 max-md:hidden", from ? "min-w-28 shrink" : "shrink-0")}>
      <ButtonGroupText className="min-w-0 text-xs font-normal">
        {from && <ChartColumnIcon aria-hidden className="size-3.5 text-muted-foreground" />}
        <span className="truncate">{label}</span>
        {from && <span className="sr-only">, {from}</span>}
      </ButtonGroupText>
      {onClear && (
        <Button variant="outline" size="icon-sm" aria-label={clear} onClick={onClear}>
          <XIcon aria-hidden />
        </Button>
      )}
    </ButtonGroup>
  );
}

/** The phone's filters and display, a select each, in a sheet the Filter button opens. */
function FilterSheet({
  search,
  display,
  options,
  count,
  changed,
  set,
  clearAll,
  onAdvanced,
  onOpenChange,
  drill,
  onClearDrill,
}: {
  search: CasesSearch;
  /** A bar of Insights pressed, as its chip names it, which the sheet shows (review R2-1). */
  drill?: string | undefined;
  onClearDrill: () => void;
  display: DisplayProps;
  options: FlatGroup[];
  count: number;
  changed: boolean;
  set: (patch: Partial<CasesSearch>) => void;
  clearAll: () => void;
  onAdvanced: () => void;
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
          {drill !== undefined && (
            <div className="flex min-h-11 items-center gap-2 text-sm">
              <ChartColumnIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                {drill}
                <span className="sr-only">, from Insights</span>
              </span>
              <Button
                variant="ghost"
                size="icon"
                touch
                aria-label="Clear the insight's filter"
                onClick={onClearDrill}
              >
                <XIcon aria-hidden />
              </Button>
            </div>
          )}
          {options.map((group) => {
            const chosen = group.items.findIndex((o) => o.patch[o.key] === search[o.key]);
            const none = Object.fromEntries(group.items.map((o) => [o.key, undefined]));
            return select(
              group.name,
              String(chosen),
              [
                { value: "-1", label: "Any" },
                ...group.items.map((o, index) => ({ value: String(index), label: o.label })),
              ],
              (value) => {
                const option = group.items[Number(value)];
                set({ ...none, ...option?.patch });
              },
            );
          })}
          <SheetClose
            render={<Button variant="outline" size="touch" className="self-start" />}
            onClick={onAdvanced}
          >
            Advanced filter
          </SheetClose>
          <DisplayPanel {...display} />
        </div>
        <SheetFooter className="flex-row">
          {changed && (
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

/** The conditions `search` adds to the View's, each in the words its chip says. */
function addedConditions(
  search: CasesSearch,
  cleared: CasesSearch,
  fields: ListField[],
  actors: { id: string; display_name: string }[],
  when: ReturnType<typeof useQueryWhen>,
): string[] {
  const own = new Set(partsOf(cleared.filter).map((part) => JSON.stringify(part)));
  return partsOf(search.filter).flatMap((part) => {
    const field = isCondition(part) ? fields.find((f) => f.key === part.field) : undefined;
    if (!field || !isCondition(part) || own.has(JSON.stringify(part))) return [];
    const label = (v: string) =>
      field.options?.find((o) => o.id === v)?.label ??
      actors.find((a) => a.id === v)?.display_name ??
      v;
    const words = conditionWords(part, field, label, when);
    return [`${words.field} ${words.op} ${words.value}`];
  });
}

/** Tells `onWords` the filter's added words each time they change. */
function useAddedWords(phrases: string[], onWords: ((phrases: string[]) => void) | undefined) {
  const tell = useEffectEvent((key: string) => onWords?.(key ? key.split("\n") : []));
  const key = phrases.join("\n");
  useEffect(() => tell(key), [key]);
}
