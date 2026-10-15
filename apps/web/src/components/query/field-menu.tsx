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
import { ListFilterIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { ListField } from "@/lib/query-fields";
import { partsOf, treeOfParts } from "./condition-chips";
import { ConditionEditor } from "./condition-editor";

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

/**
 * A Filter control over a list's fields alone (docs/client-architecture.md, Filters): each field by
 * name, a closed set's values found by typing them, and the editor of a field's condition.
 */
export function FieldMenu({
  fields,
  onAdd,
}: {
  fields: ListField[];
  onAdd: (condition: QueryCondition) => void;
}) {
  const [editing, setEditing] = useState<ListField | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Combobox
        items={fieldGroups(fields)}
        value={null}
        onValueChange={(o: FieldOption | null) => {
          if (o?.condition) onAdd(o.condition);
          else if (o) setEditing(o.field);
        }}
        itemToStringLabel={(o: FieldOption) => o.label}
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
        <ComboboxContent aria-label="Filter" className="w-64">
          <ComboboxInput showTrigger={false} placeholder="Filter by" aria-label="Filter by" />
          <ComboboxEmpty>No filter matches</ComboboxEmpty>
          <ComboboxList>
            {(group: FieldGroup) => (
              <ComboboxGroup key={group.key} items={group.items}>
                <ComboboxLabel>{group.name}</ComboboxLabel>
                <ComboboxCollection>
                  {(o: FieldOption) => (
                    <ComboboxItem key={o.label + JSON.stringify(o.condition ?? o.key)} value={o}>
                      {o.label}
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <Popover open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <PopoverContent anchor={button} align="start" aria-label="Filter" className="w-auto">
          {editing && (
            <ConditionEditor
              field={editing}
              onApply={(condition) => {
                setEditing(null);
                onAdd(condition);
              }}
              onCancel={() => setEditing(null)}
            />
          )}
        </PopoverContent>
      </Popover>
    </>
  );
}
