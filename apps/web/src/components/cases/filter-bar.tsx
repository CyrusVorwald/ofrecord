import { caseStates } from "@ofrecord/schemas/lists";
import {
  builtInField,
  builtInFields,
  caseStateWords,
  conditionsOf,
  isCondition,
  type QueryCondition,
  roleOfValue,
  shortcutConditions,
} from "@ofrecord/schemas/query";
import { conditionWords } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { ButtonGroup, ButtonGroupText } from "@ofrecord/ui/components/button-group";
import { md } from "@ofrecord/ui/hooks/use-media-query";
import { itemInView } from "@ofrecord/ui/lib/scroll-strip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ChartColumnIcon, XIcon } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { AdvancedFilter } from "@/components/query/advanced-filter";
import { ConditionChips, CutTip, notWords } from "@/components/query/condition-chips";
import { fieldGroups, joined, QueryFilterMenu } from "@/components/query/query-filter-menu";
import { SearchField } from "@/components/search-field";
import { inGroup, useActions } from "@/lib/actions";
import { apiFetch } from "@/lib/api";
import {
  type CasesSearch,
  chipTreeOf,
  type FilterKey,
  filterKeys,
  listDefaults,
  listInput,
  orders,
  sameList,
  treeOf,
  withChipTree,
  withTree,
} from "@/lib/case-list";
import { partsOf } from "@/lib/filter-groups";
import { focusShown } from "@/lib/focus";
import { grouped, noun } from "@/lib/format";
import { drillWords } from "@/lib/insights";
import { keys } from "@/lib/keys";
import { byName } from "@/lib/order";
import {
  fieldOf,
  type ListField,
  partNames,
  prefetchDefinitions,
  useProcessDefinitions,
} from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { useRecordSearch } from "@/lib/record-search";
import { useSession } from "@/lib/session";
import {
  actorDirectory,
  objectList,
  processList,
  recordChoices,
  recordOptions,
} from "@/lib/tables";
import { type CountedField, useValueCounts } from "@/lib/value-counts";
import { NAME_NOT_LOADED, useValueNames } from "@/lib/value-names";
import { DISPLAY_KEY, DisplayMenu, type DisplayProps } from "./display-menu";

/**
 * One choice the Filter menu offers, and what choosing it does: a flat filter's value, a value of an
 * Attribute's closed set (value-first, as Linear's filter search finds values), or an Attribute,
 * which opens its condition's editor.
 */
type Option =
  | { key: FilterKey; label: string; patch: Partial<CasesSearch> }
  | { key: string; label: string; field: ListField; condition?: QueryCondition | undefined };
type Group = { key: string; name: string; items: Option[] };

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

/**
 * The field and value an option's count is read by, where it names one value: a flat filter's as
 * the case query names it (a Role's pool as `role:<name>`), an any-of's first value.
 */
function countedOf(o: Option): [string, string] | null {
  const condition = isFlat(o) ? shortcutConditions({ [o.key]: o.patch[o.key] })[0] : o.condition;
  if (!condition || !isCondition(condition)) return null;
  const { field, value } = condition;
  if (Array.isArray(value)) return [field, String(value[0])];
  return isFlat(o) ? [field, String(value)] : null;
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

/**
 * The list's search and filters on Linear's pattern: a search field, one Filter control, and each
 * set filter as a chip with its own clear control; at the right, how the list is ordered and
 * grouped. On a phone the one Filter menu opens as a sheet and Display as its own control (RL-17). Every change is a new address,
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
  const [advanced, setAdvanced] = useState(false);
  const [typed, setTyped] = useState("");
  // Fetched once the person reaches for Filter, before the menu opens, and read while it is open
  // (review N9): the roles and the parties alike, so neither lands in the list under the reader's
  // typing (RL-9); reaching sets no state, so nothing on the page changes under the pointer (ST-1).
  const { parties, partyObjectId, naming, nameFailed, searchSays, prefetchParties } = useParties(
    projectId,
    choosing || advanced,
    search.party_record_id,
    typed,
  );
  const { roles, prefetchRoles } = useAskedRoles(
    projectId,
    search,
    choosing,
    search.waiting_on_role,
  );
  const client = useQueryClient();
  const reach = () => {
    prefetchRoles();
    prefetchParties();
    prefetchDefinitions(client, projectId);
  };
  const when = useQueryWhen();
  const drillLabel = useDrillLabel(projectId, search.drill, fields, processRows);
  // What the condition chips name: the filter, then the stage, the open step, the milestone and the
  // start dates (web-16, web-19).
  const chipTree = chipTreeOf(search);
  const parts = usePartFields(
    projectId,
    choosing ||
      advanced ||
      search.drill !== undefined ||
      (chipTree !== undefined && conditionsOf(chipTree).some((c) => c.field in partKinds)),
  );
  const chipFields = useMemo(() => [...parts, ...fields], [parts, fields]);
  const setKeys = filterKeys.filter((key) => search[key] !== undefined);
  // Each chip in the row by what it names, in the row's order: the controls' chips, then a chip
  // per part of the condition chips' tree (`ConditionChips`).
  const chipIds = [
    ...setKeys.map((key) => `${key}=${String(search[key])}`),
    ...partsOf(chipTree).map((part) => JSON.stringify(part)),
  ];
  const { strip, hiddenChips, slack, measureStrip } = useChipStrip(chipIds, search.view);
  // "+N" and Clear filters drawn over the row's room after its last drawn chip, so "+N" follows
  // that chip as Mercury's, Attio's and GitHub's do; moved, not resized, so the row keeps the width
  // its chips are capped by and still grows to let more in (quality web-19, 4).
  const pulled = slack ? { translate: `${-slack}px` } : undefined;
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
          label: caseStateWords[s],
          patch: { final_state: s },
        })),
      },
      // Stage, Open step and Milestone after State, value-first ("Stage › Review"), each while
      // the processes name any (web-16, web-19).
      ...fieldGroups(parts.filter((f) => f.options?.length)),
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
      ...(parties.length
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
    [
      processRows,
      actors,
      reader,
      search.assignee_actor_id,
      search.started_by,
      roles,
      parties,
      parts,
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
  const tree = treeOf(search);
  const advancedFields = useAdvancedFields(fields, tree, {
    processes: processRows,
    partyObjectId,
    parts,
  });
  /** Joins a condition to the list's filter. */
  const add = (condition: QueryCondition) =>
    go(withTree(search, joined(treeOf(search), condition)));
  /** A set filter's name and value, said once where they are the same word. */
  const chipOf = (key: FilterKey) => {
    const named = flatOptions.find((o) => o.patch[key] === search[key])?.label;
    // A chosen Party is read by its id: nameless while read, "Another record" if the reader cannot
    // see it, never the id (F-01, F-02).
    const party =
      key !== "party_record_id"
        ? undefined
        : nameFailed
          ? NAME_NOT_LOADED
          : naming
            ? ""
            : "Another record";
    const value = named ?? party ?? search[key];
    return value === filterNames[key] ? value : `${filterNames[key]}: ${value}`;
  };
  const nameOf = useValueNames(tree ? conditionsOf(tree) : [], (key) =>
    chipFields.find((f) => f.key === key),
  );
  useAddedWords(
    [
      ...setKeys
        .filter((key) => search[key] !== cleared[key])
        // "Waiting on Ada Approver"; a state alone by its name, "Approved".
        .map((key) =>
          key === "final_state" ? chipOf(key).replace(/^.*: /, "") : chipOf(key).replace(": ", " "),
        ),
      ...addedConditions(search, cleared, chipFields, nameOf, when),
    ],
    onWords,
  );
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
      run: () => setShowing((open) => !open),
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
      <ConditionChips
        tree={chipTree}
        fieldOf={(key) => chipFields.find((f) => f.key === key)}
        onChange={(rest) => {
          // Every flat filter a control sets kept (review M2).
          go(withChipTree(search, rest));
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
      {/* The one Filter menu at every width; on a phone a bottom sheet (RL-17, CT-7). */}
      <div className="shrink-0">
        <QueryFilterMenu<Option>
          groups={options}
          onAdd={add}
          onChoose={(o) => {
            if (isFlat(o)) set(o.patch);
          }}
          onAdvanced={() => setAdvanced(true)}
          countOf={countOf}
          countedBy={countedOf}
          onOpenChange={(open) => {
            setChoosing(open);
            // Kept once closed, so a Party just found still names its chip; reset for the next.
            if (open) setTyped("");
          }}
          onReach={reach}
          onTyped={setTyped}
          emptySays={searchSays}
        />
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
       * The other chips on one row of their own, so the toolbar never wraps and the list never
       * moves as one is added (review S7; RL-13's strip). Below 768 px it scrolls sideways. From
       * 768 px it shows whole chips only and does not scroll: a chip wholly or partly out of view
       * is not drawn and leaves the tab order for "+N", which opens them all, as Mercury's bar
       * ends in "+ 1 more" (R2-2, R3-3, web-19). It keeps room for a chip while the search box
       * gives way first.
       */}
      <div
        ref={strip}
        onScroll={measureStrip}
        // On a phone, a row of its own under the toolbar, scrolled sideways, as Linear's chips.
        className="flex items-center gap-1 overflow-x-auto py-0.5 empty:hidden max-md:order-last max-md:w-full md:min-w-28 md:grow md:basis-48 md:overflow-x-hidden md:[&>[inert]]:invisible"
      >
        {chips}
      </div>
      {hiddenChips > 0 && (
        <MoreChips count={hiddenChips} style={pulled}>
          {chips}
        </MoreChips>
      )}
      {changed && (
        // Outside the row, so it shows however many chips the row holds (review R3-3).
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAll}
          style={pulled}
          // On a phone each chip clears itself, and the list's foot offers Clear filters.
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
      <DisplayMenu {...display} open={showing} onOpenChange={setShowing} onPhone />
      {menu}
    </div>
  );
}

/** "+N", the chips out of the row's view, all of them in a list beside it (R2-2, R3-3). */
function MoreChips({
  count,
  style,
  children,
}: {
  count: number;
  style: CSSProperties | undefined;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AnchoredLayer
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 text-muted-foreground tabular-nums max-md:hidden"
          aria-label={`${grouped(count)} more ${noun(count, "filter")}`}
          style={style}
        >
          +{count}
        </Button>
      }
      title="Filters"
      titleHidden
      align="end"
      className="w-auto max-w-96"
    >
      <div className="flex flex-col items-start gap-1">{children}</div>
    </AnchoredLayer>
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
    partyObjectId: string | undefined;
    parts: ListField[];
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
      ...fieldOf("cases", key),
      ...extra,
    });
    const base = [
      named("process", { options: known.processes.map((p) => ({ id: p.id, label: p.name })) }),
      named("state", { options: caseStates.map((s) => ({ id: s, label: caseStateWords[s] })) }),
      ...known.parts,
      named("waiting_on"),
      named("no_one_able"),
      named("started_by"),
      named("following"),
      named("overdue"),
      named("delivery_failed"),
      // Found by name on the server, as a reference's values are: no list is whole (F-01).
      named("party", { recordObjectId: known.partyObjectId }),
      ...fields,
    ];
    const extra = builtInFields.cases.filter(
      (f) => used.includes(f.key) && !base.some((b) => b.key === f.key),
    );
    return [...base, ...extra];
  }, [fields, known.processes, known.partyObjectId, known.parts, usedKey]);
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
  const read = {
    queryKey: keys.waitingOnRoles(input as Record<string, unknown>),
    // Fetched again after a case's change (`everyWaitingOnRoles`), not on every change of the
    // list's own filters (R2-7).
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch("list-cases", input, { signal }),
  };
  const client = useQueryClient();
  const prefetchRoles = () => void client.prefetchQuery(read);
  const totals = useQuery({ ...read, enabled }).data?.group_totals;
  const roles = useMemo(() => {
    const named = new Set<string>();
    for (const g of totals ?? []) {
      const role = roleOfValue(g.key);
      if (role !== null) named.add(role);
    }
    if (chosen) named.add(chosen);
    return [...named].sort(byName);
  }, [totals, chosen]);
  return { roles, prefetchRoles };
}

/**
 * The chip row's overflow (review R2-2): how many chips lie wholly or partly out of its view, past
 * its end or, once it has moved, before its start, each made inert, which from 768 px also leaves
 * it undrawn (web-19), measured as the row resizes, scrolls, or its chips change.
 *
 * The row moves for the chips `ids` names (web-19): chips just added within the same View, every
 * earlier one still there, come into view, the row starting on a whole chip so the older ones fold
 * into "+N" first, again as their names arrive and widen them or the row resizes, until the reader
 * presses or types in the row (ST-1). Another View, or any other change made outside the row (Clear
 * filters, Back, Forward, the palette, "+N"'s list), shows the row from its start; a chip cleared or
 * edited from the row leaves it starting on a whole chip, as a resize does. Arriving, it shows from
 * its start.
 */
function useChipStrip(ids: string[], view: string | undefined) {
  const strip = useRef<HTMLDivElement>(null);
  const [hiddenChips, setHidden] = useState(0);
  // The room after the last drawn chip while some are hidden, which "+N" is drawn over.
  const [slack, setSlack] = useState(0);
  // The places of the chips just added, while the row brings them into view.
  const added = useRef<{ first: number; last: number } | null>(null);
  const shown = useRef<{ ids: string[]; view: string | undefined } | null>(null);
  // Whether the reader's last press or key was in the row, or in a chip's editor it opened.
  const worked = useRef(false);
  const measureStrip = useCallback(() => {
    const row = strip.current;
    if (!row) return;
    const { left: start, right: end } = row.getBoundingClientRect();
    // From 768 px, where "+N" opens them; on a phone every chip stays in the tab order, and Tab
    // scrolls the row to the one it reaches (web-19).
    const wide = window.matchMedia(md).matches;
    let past = 0;
    let drawnEnd = start;
    for (const chip of row.children) {
      const { left, right } = chip.getBoundingClientRect();
      // A chip out of view leaves the tab order, so focus never lands where it cannot be seen;
      // "+N" opens it (review R3-3).
      const hidden = wide && (right > end + 1 || left < start - 1);
      chip.toggleAttribute("inert", hidden);
      if (hidden) past += 1;
      else drawnEnd = Math.max(drawnEnd, right);
    }
    setHidden(past);
    setSlack(past ? Math.max(0, end - drawnEnd) : 0);
  }, []);
  /** Moves the row for what changed: the chips just added into view, else to a whole chip. */
  const place = useCallback(() => {
    const row = strip.current;
    if (!row) return;
    if (added.current) bringIn(row, added.current.first, added.current.last);
    else snapStart(row);
    measureStrip();
  }, [measureStrip]);
  useEffect(() => {
    const row = strip.current;
    if (!row) return;
    const watch = new ResizeObserver(place);
    watch.observe(row);
    // A name read late widens its chip: the chips just added are brought in again (review M3).
    // It replaces a placeholder, or the id a part is named by until its process is read, whose
    // text changes in place.
    const changes = new MutationObserver(() => {
      const at = added.current;
      if (at) bringIn(row, at.first, at.last);
      measureStrip();
    });
    changes.observe(row, { childList: true, subtree: true, characterData: true });
    // Reached by the keyboard, a chip comes into view whole, as a ScrollStrip's item does; the
    // browser's own scroll on focus can leave it cut at the edge (web-19).
    const reach = (event: FocusEvent) => {
      const chip = [...row.children].find((c) => c.contains(event.target as Node));
      if (chip instanceof HTMLElement && (event.target as Element).matches(":focus-visible"))
        itemInView(row, chip, true);
    };
    row.addEventListener("focusin", reach);
    // Once the reader works in the row, it no longer moves for chips just added (ST-1). Each press
    // or key on the page says where the reader last worked, so a key that only passed through the
    // row, or an editor cancelled, does not count once they press elsewhere (re-check R1).
    const note = (event: Event) => {
      worked.current = inRow(row, event.target);
      if (worked.current) added.current = null;
    };
    document.addEventListener("pointerdown", note, true);
    document.addEventListener("keydown", note, true);
    measureStrip();
    return () => {
      watch.disconnect();
      changes.disconnect();
      row.removeEventListener("focusin", reach);
      document.removeEventListener("pointerdown", note, true);
      document.removeEventListener("keydown", note, true);
    };
  }, [measureStrip, place]);
  const key = ids.join("\n");
  useLayoutEffect(() => {
    const now = key ? key.split("\n") : [];
    const before = shown.current;
    shown.current = { ids: now, view };
    const row = strip.current;
    const inRow = worked.current;
    worked.current = false;
    if (!row || !before) return;
    // A pure add: the same View, every chip it showed still there (review M1).
    const pure = view === before.view && before.ids.every((id) => now.includes(id));
    const places = now.flatMap((id, i) => (before.ids.includes(id) ? [] : [i]));
    added.current =
      pure && places.length
        ? { first: places[0] as number, last: places[places.length - 1] as number }
        : null;
    if (view !== before.view || (!added.current && !inRow)) row.scrollLeft = 0;
    place();
  }, [key, view, place]);
  return { strip, hiddenChips, slack, measureStrip };
}

/**
 * Scrolls the row so the chips from `first` to `last` show whole, starting on a whole chip: the
 * earliest that leaves room for them, or the first of them where they are wider than the row. Run
 * again as the row resizes, so a wider row shows more of the older chips from a whole one. From
 * 768 px, where the row hides a chip it cuts, the browser would stop the scroll short where the
 * chips after that start fill less than the row, leaving part of an older chip before it, so the
 * last chip takes the shortfall as a margin after it until the row next moves (`unpad`). A margin,
 * not the row's padding, which would narrow the width every chip's `max-w-full` reads and cut it.
 * On a phone a cut chip is drawn, so the browser's own stop is right there.
 */
function bringIn(row: HTMLElement, first: number, last: number) {
  const chips = [...row.children];
  const from = chips[first];
  const to = chips[last];
  if (!from || !to) return;
  const left = row.getBoundingClientRect().left;
  const offset = (chip: Element) => chip.getBoundingClientRect().left - left + row.scrollLeft;
  const end = to.getBoundingClientRect().right - left + row.scrollLeft;
  const room = row.clientWidth + 1;
  const start = offset(
    chips.find((chip, i) => i === first || end - offset(chip) <= room) as Element,
  );
  // How far the row could scroll without the margin, and how much more the start needs.
  const held = chips.reduce((sum, chip) => sum + marginOf(chip), 0);
  const reach = Math.max(0, row.scrollWidth - held - row.clientWidth);
  const short = window.matchMedia(md).matches ? Math.max(0, Math.ceil(start - reach)) : 0;
  const tail = row.lastElementChild;
  if (
    Math.abs(row.scrollLeft - start) <= 1 &&
    held === short &&
    (!short || marginOf(tail) === short)
  )
    return;
  unpad(row);
  if (short && tail instanceof HTMLElement) tail.style.marginInlineEnd = `${short}px`;
  row.scrollLeft = start;
}

/** Whether `target` is in the row, or in a layer one of its chips opened, such as its editor. */
function inRow(row: HTMLElement, target: EventTarget | null) {
  for (let at = target instanceof Element ? target : null; at; at = at.parentElement) {
    if (at === row) return true;
    if (at.id && row.querySelector(`[aria-controls="${CSS.escape(at.id)}"]`)) return true;
  }
  return false;
}

/** The margin `bringIn` gave `chip`, in px. */
const marginOf = (chip: Element | null) =>
  chip instanceof HTMLElement ? Number.parseFloat(chip.style.marginInlineEnd) || 0 : 0;

/** Takes away the margin `bringIn` gave the row's last chip, from whichever chip holds it now. */
function unpad(row: HTMLElement) {
  for (const chip of row.children)
    if (chip instanceof HTMLElement && chip.style.marginInlineEnd) chip.style.marginInlineEnd = "";
}

/**
 * Moves the row back to the start of a chip it cuts at its start, which a removal or a resize
 * leaves where the browser clamps it (review M2), and to 0 once every chip fits. The margin
 * `bringIn` gave the last chip goes first, so the row never keeps a space it no longer needs.
 */
function snapStart(row: HTMLElement) {
  unpad(row);
  if (row.scrollWidth <= row.clientWidth + 1) {
    row.scrollLeft = 0;
    return;
  }
  const left = row.getBoundingClientRect().left;
  const cut = [...row.children].find((chip) => chip.getBoundingClientRect().right > left + 1);
  const at = cut?.getBoundingClientRect().left ?? left;
  if (at < left - 1) row.scrollLeft -= left - at;
}

/** The kind of a process's parts each field's values are. */
const partKinds = {
  stage: "stages",
  open_requirement: "requirements",
  milestone: "milestones",
} as const;
const partFields = Object.keys(partKinds) as (keyof typeof partKinds)[];

/**
 * The case query's Stage, Open step and Milestone as the list offers them (web-16, web-19): each
 * one's values the parts of that kind in the Project's processes' current versions, by id, each
 * once, named as the first process names it, read while `enabled`. Until they are read, a part is
 * named by its id.
 */
function usePartFields(projectId: string, enabled: boolean): ListField[] {
  const { definitions } = useProcessDefinitions(projectId, enabled);
  // The names as one key, so the fields are new only when they change.
  const named = JSON.stringify(
    partFields.map((key) => [...partNames(definitions, partKinds[key])]),
  );
  return useMemo(
    () =>
      (JSON.parse(named) as [string, string][][]).map((names, i) => ({
        ...fieldOf("cases", partFields[i] as string),
        options: names.map(([id, label]) => ({ id, label })),
      })),
    [named],
  );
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
): string {
  const { definitions } = useProcessDefinitions(projectId, drill !== undefined);
  const fieldOf = (key: string) => fields.find((f) => f.key === key) ?? builtInField("cases", key);
  const nameOf = useValueNames(drill ? [drill] : [], fieldOf);
  if (!drill) return "";
  // Only the kind its field names, so a stage and a requirement sharing an id keep their names.
  const kind = partKinds[drill.field as keyof typeof partKinds];
  const parts = kind ? partNames(definitions, kind) : new Map<string, string>();
  const field = fieldOf(drill.field);
  const label = (v: string) =>
    parts.get(v) ??
    processes.find((p) => p.id === v)?.name ??
    caseStateWords[v as keyof typeof caseStateWords] ??
    (field ? nameOf(field, v) : v);
  return drillWords(drill, fieldOf, label);
}

const partyOption = (r: { id: string; title: string | null }): Option => ({
  key: "party_record_id",
  label: r.title ?? "Party",
  patch: { party_record_id: r.id },
});

/** What the menu says for no row, while it cannot yet say none match. */
function searchSaying(
  objects: { isPaused: boolean; isError: boolean; isPending: boolean },
  search: { paused: boolean; error: unknown; waiting: boolean },
) {
  if (objects.isPaused || search.paused) return "Waiting for a connection";
  if (objects.isError || search.error) return "Could not search";
  return objects.isPending || search.waiting ? "Searching" : undefined;
}

/**
 * The Organization's Parties, the records of the built-in Party object: one page, read while the
 * Filter menu or the phone's sheet is open, not on every visit, those `typed` finds on the server
 * added below it (F-01), and the one chosen, read by its id whenever the page does not hold it,
 * which names its chip.
 */
function useParties(
  projectId: string,
  choosing: boolean,
  chosen: string | undefined,
  typed: string,
) {
  const client = useQueryClient();
  const isParty = (o: { is_builtin: boolean; slug: string }) => o.is_builtin && o.slug === "party";
  const objects = useQuery({ ...objectList(projectId), enabled: choosing });
  const party = objects.data?.items.find(isParty);
  const reading = choosing && party !== undefined;
  const page = useRecordSearch(party?.id, "", reading).records;
  const search = useRecordSearch(party?.id, typed, reading);
  const found = search.records;
  const one = useQuery({
    ...recordOptions(chosen ?? ""),
    enabled: chosen !== undefined && !page.some((r) => r.id === chosen),
  });
  const held = one.data?.items;
  const parties = useMemo(() => {
    const byId = new Map([...page, ...found, ...(held ?? [])].map((r) => [r.id, r]));
    return [...byId.values()];
  }, [page, found, held]);
  /** Warms the parties' read as the reader reaches for Filter, drawing nothing (RL-9, ST-1). */
  const prefetchParties = () =>
    void client.fetchQuery(objectList(projectId)).then(
      (objects) => {
        const object = objects.items.find(isParty);
        if (object) return client.prefetchInfiniteQuery(recordChoices(object.id));
      },
      () => {},
    );
  return {
    parties,
    partyObjectId: party?.id,
    naming: one.isPending,
    nameFailed: one.isError,
    searchSays: typed.trim() ? searchSaying(objects, search) : undefined,
    prefetchParties,
  };
}

/** Puts focus on the Filter control, where a cleared filter leaves the reader. */
export const focusFilter = () => focusShown(document.getElementById("filter"));

/** A set filter: its name and value, and a control that clears it. */
function Chip({
  label,
  from,
  clear,
  onClear,
}: {
  label: string;
  /** Where a chip came from, said by an icon and heard in words: Insights' (review S7). */
  from?: string;
  clear: string;
  onClear: () => void;
}) {
  return (
    // The drill's chip gives way after the search box, its words cut before its clear (R3-3).
    // No chip is wider than the row it sits in, so the first is always wholly in view; its words
    // stop at 14rem, about 16rem with its clear (web-18), and a tooltip says them whole (web-19).
    <CutTip words={label}>
      <ButtonGroup className={cn("max-w-full", from ? "min-w-28 shrink" : "shrink-0")}>
        <ButtonGroupText className="min-w-0 max-w-56 text-xs font-normal">
          {from && <ChartColumnIcon aria-hidden className="size-3.5 text-muted-foreground" />}
          <span className="truncate">{label}</span>
          {from && <span className="sr-only">, {from}</span>}
        </ButtonGroupText>
        <Button variant="outline" size="icon-sm" aria-label={clear} onClick={onClear}>
          <XIcon aria-hidden />
        </Button>
      </ButtonGroup>
    </CutTip>
  );
}

/**
 * The conditions `search` adds to the View's, each in the words its chip says: a stage and the start
 * dates too, and a "not" of one condition turned over, "Started on or after 5 Oct" (review S3).
 */
function addedConditions(
  search: CasesSearch,
  cleared: CasesSearch,
  fields: ListField[],
  nameOf: (field: ListField, value: string) => string,
  when: ReturnType<typeof useQueryWhen>,
): string[] {
  const fieldOf = (key: string) => fields.find((f) => f.key === key);
  const own = new Set(partsOf(chipTreeOf(cleared)).map((part) => JSON.stringify(part)));
  return partsOf(chipTreeOf(search)).flatMap((part) => {
    if (own.has(JSON.stringify(part))) return [];
    const turned = notWords(part, fieldOf, nameOf, when);
    if (turned) return [turned];
    const field = isCondition(part) ? fieldOf(part.field) : undefined;
    if (!field || !isCondition(part)) return [];
    const words = conditionWords(part, field, (v) => nameOf(field, v), when);
    return [`${words.field} ${words.op} ${words.value}`];
  });
}

/** Tells `onWords` the filter's added words each time they change. */
function useAddedWords(phrases: string[], onWords: ((phrases: string[]) => void) | undefined) {
  const tell = useEffectEvent((key: string) => onWords?.(key ? key.split("\n") : []));
  const key = phrases.join("\n");
  useEffect(() => tell(key), [key]);
}
