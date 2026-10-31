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
import { Popover, PopoverContent } from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { ListFilterIcon } from "lucide-react";
import { useRef, useState } from "react";
import { afterLayerCloses, useBackCloses } from "@/components/form-dialog";
import { partsOf, treeOfParts } from "@/lib/filter-groups";
import type { ListField } from "@/lib/query-fields";
import { ConditionEditor, Counted, countWords, useValueFocus } from "./condition-editor";

/** A field's choice in the Filter menu: one of its values, or the field, which opens its editor. */
export type FieldOption = {
  key: string;
  label: string;
  field: ListField;
  condition?: QueryCondition | undefined;
};
export type FieldGroup = { key: string; name: string; items: FieldOption[] };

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

/** The Filter menu's groups for the case query's fields: each Attribute, its values where they are a closed set. */
export const fieldGroups = (fields: ListField[]): FieldGroup[] =>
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

/** One choice of the menu, with how many rows hold its value where the list counted it. */
function FieldItem({
  option,
  countOf,
}: {
  option: FieldOption;
  countOf: ((field: string, value: string) => number | undefined) | undefined;
}) {
  const value = option.condition?.value;
  const n = Array.isArray(value) ? countOf?.(option.key, String(value[0])) : undefined;
  return (
    <ComboboxItem value={option} aria-description={countWords(n, ["record", "records"])}>
      <span className="truncate">{option.label}</span>
      <Counted n={n} noun={["record", "records"]} />
    </ComboboxItem>
  );
}

/** The fields of a menu whose values it lists, for their counts. */
export const countedFieldsOf = (fields: ListField[]) =>
  fields.flatMap((f) =>
    f.options?.length ? [{ field: f.key, values: f.options.map((o) => o.id) }] : [],
  );

/**
 * A Filter control over a list's fields alone (docs/client-architecture.md, Filters): each field by
 * name, a closed set's values found by typing them, each with how many rows hold it where the list
 * counted them, and the editor of a field's condition.
 */
export function FieldMenu({
  fields,
  onAdd,
  countOf,
  onOpenChange,
}: {
  fields: ListField[];
  onAdd: (condition: QueryCondition) => void;
  countOf?: ((field: string, value: string) => number | undefined) | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [editing, setEditing] = useState<ListField | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const valueFocus = useValueFocus();
  // On a phone the value's editor takes a history entry, so Back closes it (CT-7, re-check R2-N4).
  useBackCloses(useIsMobile() && editing !== null, () => setEditing(null));
  return (
    <>
      <Combobox
        phoneSheet
        items={fieldGroups(fields)}
        value={null}
        onValueChange={(o: FieldOption | null) => {
          if (o?.condition) onAdd(o.condition);
          else if (o) setEditing(o.field);
        }}
        itemToStringLabel={(o: FieldOption) => o.label}
        onOpenChange={onOpenChange}
        autoHighlight
      >
        <ComboboxTrigger
          aria-label="Filter"
          render={
            <Button
              ref={button}
              variant="ghost"
              size="sm"
              touch
              className="text-muted-foreground"
            />
          }
        >
          <ListFilterIcon aria-hidden />
          Filter
        </ComboboxTrigger>
        {/* On a phone a sheet at the screen's foot, as the case list's Filter (RL-17). */}
        <ComboboxContent aria-label="Filter" className="w-64" phoneSheet>
          <ComboboxInput showTrigger={false} placeholder="Filter by" aria-label="Filter by" />
          <ComboboxEmpty>No filter matches</ComboboxEmpty>
          <ComboboxList aria-label="Filters">
            {(group: FieldGroup) => (
              <ComboboxGroup key={group.key} items={group.items}>
                <ComboboxLabel>{group.name}</ComboboxLabel>
                <ComboboxCollection>
                  {(o: FieldOption) => (
                    <FieldItem
                      key={o.label + JSON.stringify(o.condition ?? o.key)}
                      option={o}
                      countOf={countOf}
                    />
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <Popover open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <PopoverContent
          initialFocus={valueFocus.initialFocus}
          anchor={button}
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
                // The filter moves the address once the editor's entry is gone (R2-N4).
                afterLayerCloses(() => onAdd(condition));
              }}
              onCancel={() => setEditing(null)}
              counts={countOf && ((value: string) => countOf(editing.key, value))}
            />
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
