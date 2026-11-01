import type { QueryCondition, QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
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
import { ListFilterIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { bind, useActions } from "@/lib/actions";
import { chooseFirstOnEnter } from "@/lib/combobox-keys";
import { partsOf, treeOfParts } from "@/lib/filter-groups";
import { folded } from "@/lib/folded";
import type { ListField } from "@/lib/query-fields";
import { type OptionGroup, useSettledGroups } from "@/lib/settled-groups";
import { ConditionEditor, Counted, countWords, useValueFocus } from "./condition-editor";

/**
 * One choice of the Filter menu: a value of a field, which joins its condition; a field, which
 * opens its editor; or something the caller does itself, such as a flat filter's `patch`.
 */
export interface MenuOption {
  key: string;
  label: string;
  field?: ListField;
  condition?: QueryCondition | undefined;
  patch?: unknown;
}
/** An option as the menu holds it, with its group's name, which typing finds and a row says. */
type Placed<O> = O & { group: string };

/**
 * The tree with `condition` joined: a value of a field already filtered by "is any of" joins that
 * condition's values, as Linear's filter adds a value to a chip it has; else a condition of its own.
 */
export function joined(tree: QueryFilter | undefined, condition: QueryCondition) {
  const parts = partsOf(tree);
  const same = parts.findIndex(
    (p) =>
      "field" in p && p.field === condition.field && p.op === "any_of" && condition.op === "any_of",
  );
  if (same === -1) return treeOfParts([...parts, condition]);
  const held = parts[same] as QueryCondition;
  const values = [...new Set([...(held.value as string[]), ...(condition.value as string[])])];
  return treeOfParts(parts.map((p, i) => (i === same ? { ...held, value: values } : p)));
}

/** The Filter menu's groups for a query's fields: each Attribute, its values where they are a closed set. */
export const fieldGroups = (
  fields: ListField[],
): OptionGroup<MenuOption & { field: ListField }>[] =>
  fields.map((field) => ({
    key: field.key,
    name: field.name,
    items: field.options?.length
      ? field.options.map((o) => ({
          key: field.key,
          label: o.label,
          field,
          condition: { field: field.key, op: "any_of" as const, value: [o.id] },
        }))
      : [{ key: field.key, label: `${field.name}…`, field }],
  }));

/** The fields of a menu whose values it lists, for their counts. */
export const countedFieldsOf = (fields: ListField[]) =>
  fields.flatMap((f) =>
    f.options?.length ? [{ field: f.key, values: f.options.map((o) => o.id) }] : [],
  );

/** The key that opens Filter, as Linear's F does. */
const FILTER_KEY = bind("f");

const ADVANCED = "advanced";

/** An option's identity in the menu: its words and what choosing it does. */
const optionId = (o: MenuOption) => o.label + JSON.stringify(o.patch ?? o.condition ?? o.key);

/** The field and value a value's count is read by, where it names one. */
const conditionValue = (o: MenuOption): [string, string] | null =>
  o.condition && Array.isArray(o.condition.value)
    ? [o.condition.field, String(o.condition.value[0])]
    : null;

/** Typing finds an option by its words or its group's name, so "sta" lists State's values (F-06). */
const matches = (o: Placed<MenuOption>, typed: string) => {
  const q = folded(typed);
  return folded(o.label).includes(q) || folded(o.group).includes(q);
};

/** The path a row says while typing, "State › ", unless its words already say the group. */
const pathOf = (o: Placed<MenuOption>) =>
  folded(o.label).startsWith(folded(o.group)) ? "" : `${o.group} › `;

/**
 * The groups, one array for as long as their options are the same, so a caller that builds them
 * each render keeps the menu's highlighted row.
 */
function useHeldGroups<O extends MenuOption>(groups: OptionGroup<Placed<O>>[]) {
  const key = groups.map((g) => g.key + g.name + g.items.map(optionId).join()).join();
  const [held, setHeld] = useState({ key, groups });
  if (held.key !== key) setHeld({ key, groups });
  return held.key === key ? held.groups : groups;
}

/**
 * The one Filter menu over a query's fields (docs/client/lists.md, The case list, Views, and My work, the filter bar), on the case
 * list, a records list, and the Decisions and Requirements lists: `f` opens it, typing finds a
 * value or a field by name with each row saying its path, the first row is Enter's, what is read
 * after it opened goes below what it shows (RL-9), and a field opens its condition's editor beside
 * it, on a phone a sheet that Back closes (CT-7). `list-tools.tsx`'s `FilterMenu` is another
 * control: it sets address keys, not the query tree.
 */
export function QueryFilterMenu<O extends MenuOption = MenuOption>({
  groups,
  onAdd,
  onChoose,
  onAdvanced,
  countOf,
  countedBy = conditionValue,
  noun = ["case", "cases"],
  onOpenChange,
  onReach,
  onTyped,
  emptySays,
}: {
  groups: OptionGroup<O>[];
  onAdd: (condition: QueryCondition) => void;
  /** Chose an option that is neither a value of a field nor a field. */
  onChoose?: (option: O) => void;
  /** Offers the Advanced filter, last. */
  onAdvanced?: (() => void) | undefined;
  countOf?: ((field: string, value: string) => number | undefined) | undefined;
  /** The field and value an option's count is read by, where the caller's name other values. */
  countedBy?: (option: O) => [string, string] | null;
  /** What `countOf` counts. */
  noun?: [string, string];
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** The person reached for Filter: warm what the menu reads, drawing nothing (RL-9, ST-1). */
  onReach?: (() => void) | undefined;
  /** What the person typed, where the caller searches the server for more values. */
  onTyped?: ((typed: string) => void) | undefined;
  /** What no row means while the caller's search has not answered. */
  emptySays?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [editing, setEditing] = useState<ListField | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const valueFocus = useValueFocus();
  const hasAdvanced = onAdvanced !== undefined;
  const placed = useMemo(() => {
    const all: OptionGroup<O>[] = hasAdvanced
      ? [
          ...groups,
          {
            key: ADVANCED,
            name: "Group conditions",
            items: [{ key: ADVANCED, label: "Advanced filter…" } as O],
          },
        ]
      : groups;
    return all.map((g) => ({ ...g, items: g.items.map((o) => ({ ...o, group: g.name })) }));
  }, [groups, hasAdvanced]);
  const shown = useSettledGroups(useHeldGroups<O>(placed), open, optionId);
  const countOfOption = (o: O) => {
    const at = countedBy(o);
    return at ? countOf?.(at[0], at[1]) : undefined;
  };
  useActions([
    {
      id: "filter",
      label: "Filter",
      key: FILTER_KEY,
      scope: "page",
      kind: "focus",
      opens: true,
      run: () => {
        // What the menu reads is fetched from the key's press, as from a hover or focus (review R2-7).
        onReach?.();
        document.getElementById("filter")?.click();
      },
    },
  ]);
  const choose = (o: Placed<O> | null) => {
    if (!o) return;
    if (o.condition) onAdd(o.condition);
    else if (o.field) setEditing(o.field);
    else if (o.key === ADVANCED) onAdvanced?.();
    else onChoose?.(o);
  };
  return (
    <>
      <Combobox
        phoneSheet
        items={shown}
        value={null}
        onValueChange={choose}
        itemToStringLabel={(o: Placed<O>) => o.label}
        filter={(o: Placed<O>, query: string) => matches(o, query)}
        // Only what the reader types searches; a choice filling the box does not.
        onInputValueChange={(text: string, { reason }: { reason: string }) => {
          if (reason !== "input-change") return;
          setTyped(text);
          onTyped?.(text);
        }}
        onOpenChange={(next: boolean) => {
          setOpen(next);
          setTyped("");
          onOpenChange?.(next);
        }}
        autoHighlight
      >
        <ComboboxTrigger
          id="filter"
          aria-label="Filter"
          render={
            <Button
              ref={button}
              variant="ghost"
              size="sm"
              touch
              className="text-muted-foreground"
              onPointerEnter={onReach}
              onPointerDown={onReach}
              onFocus={onReach}
            />
          }
        >
          <ListFilterIcon aria-hidden />
          Filter
        </ComboboxTrigger>
        {/* The one Filter menu at every width; on a phone a bottom sheet (RL-17, CT-7). */}
        <ComboboxContent aria-label="Filter" className="w-64" phoneSheet>
          <ComboboxInput
            showTrigger={false}
            placeholder="Filter by"
            aria-label="Filter by"
            onKeyDown={chooseFirstOnEnter}
          />
          <ComboboxEmpty>{emptySays ?? "No filter matches"}</ComboboxEmpty>
          <ComboboxList aria-label="Filters">
            {(group: OptionGroup<Placed<O>>) => (
              <ComboboxGroup key={group.key} items={group.items}>
                {/* While typing each row says its path, so the heading is for a screen reader alone. */}
                <ComboboxLabel className={typed.trim() ? "sr-only" : undefined}>
                  {group.name}
                </ComboboxLabel>
                <ComboboxCollection>
                  {(o: Placed<O>) => {
                    const n = countOfOption(o);
                    return (
                      <ComboboxItem
                        key={optionId(o)}
                        value={o}
                        aria-description={countWords(n, noun)}
                      >
                        <span className="truncate">
                          {typed.trim() && (
                            <span aria-hidden className="text-muted-foreground">
                              {pathOf(o)}
                            </span>
                          )}
                          {o.label}
                        </span>
                        <Counted n={n} noun={noun} />
                      </ComboboxItem>
                    );
                  }}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {/* The field's condition, beside Filter; on a phone a sheet that Back closes (CT-7). */}
      <AnchoredLayer
        open={editing !== null}
        onOpenChange={(next) => !next && setEditing(null)}
        anchor={button}
        title={editing ? `Filter by ${editing.name}` : "Filter"}
        titleHidden
        initialFocus={valueFocus.initialFocus}
        className="w-auto"
      >
        {editing && (
          <ConditionEditor
            formRef={valueFocus.form}
            field={editing}
            onApply={(condition) => {
              // Closed and applied at once: the layer's history waits the filter's address out
              // until the editor's entry is gone (R2-N4).
              setEditing(null);
              onAdd(condition);
            }}
            onCancel={() => setEditing(null)}
            counts={countOf && ((value: string) => countOf(editing.key, value))}
            noun={noun}
          />
        )}
      </AnchoredLayer>
    </>
  );
}
