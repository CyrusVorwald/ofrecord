import {
  conditionsOf,
  isCondition,
  isNot,
  isOr,
  type QueryCondition,
  type QueryFilter,
} from "@ofrecord/schemas/query";
import { conditionWords } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { ButtonGroup } from "@ofrecord/ui/components/button-group";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { XIcon } from "lucide-react";
import { useState } from "react";
import { partsOf, treeOfParts } from "@/lib/filter-groups";
import type { ListField } from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { ConditionEditor, useValueFocus } from "./condition-editor";

/**
 * The filter's conditions as chips (docs/client-architecture.md, Filters), as Linear's filter bar
 * shows them: "Amount more than 10,000", which opens its editor, and a control that clears it. A
 * group of conditions is named by how it joins them ("Any of 2 conditions") and opens the Advanced
 * filter, where it is edited.
 */
export function ConditionChips({
  tree,
  fieldOf,
  label,
  onChange,
  onAdvanced,
}: {
  tree: QueryFilter | undefined;
  fieldOf: (key: string) => ListField | undefined;
  /** A value's name: a person's, a Record's. */
  label?: (value: string) => string;
  onChange: (tree: QueryFilter | undefined) => void;
  /** Opens the Advanced filter, where a group is edited; without it a group is only cleared. */
  onAdvanced?: (() => void) | undefined;
}) {
  const parts = partsOf(tree);
  const replace = (i: number, part: QueryFilter | null) =>
    onChange(treeOfParts(parts.flatMap((p, j) => (j === i ? (part ? [part] : []) : [p]))));
  return parts.map((part, i) => {
    const field = isCondition(part) ? fieldOf(part.field) : undefined;
    return field && isCondition(part) ? (
      <ConditionChip
        key={`${i}:${JSON.stringify(part)}`}
        condition={part}
        field={field}
        label={label}
        onChange={(next) => replace(i, next)}
      />
    ) : (
      <Chip
        key={`${i}:${JSON.stringify(part)}`}
        words={groupWords(part)}
        onOpen={onAdvanced}
        onClear={() => replace(i, null)}
      />
    );
  });
}

/** A group of conditions in words: how it joins them, and how many it holds. */
function groupWords(part: QueryFilter): string {
  const n = conditionsOf(part).length;
  const noun = n === 1 ? "condition" : "conditions";
  if (isNot(part)) return `None of ${n} ${noun}`;
  if (isOr(part)) return `Any of ${n} ${noun}`;
  return isCondition(part) ? "A condition" : `All of ${n} ${noun}`;
}

function ConditionChip({
  condition,
  field,
  label,
  onChange,
}: {
  condition: QueryCondition;
  field: ListField;
  label: ((value: string) => string) | undefined;
  onChange: (condition: QueryCondition | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const valueFocus = useValueFocus();
  const when = useQueryWhen();
  const optionLabel = (v: string) =>
    field.options?.find((o) => o.id === v)?.label ?? label?.(v) ?? v;
  const words = conditionWords(condition, field, optionLabel, when);
  return (
    <ButtonGroup className="max-w-80 shrink-0 max-md:hidden">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button variant="outline" size="sm" className="min-w-0 font-normal">
              <span className="truncate">
                {words.field} <span className="text-muted-foreground">{words.op}</span>{" "}
                {words.value}
              </span>
            </Button>
          }
        />
        <PopoverContent
          initialFocus={valueFocus.initialFocus}
          align="start"
          aria-label={`Filter by ${field.name}`}
          className="w-auto"
        >
          <ConditionEditor
            formRef={valueFocus.form}
            field={field}
            initial={condition}
            onApply={(next) => {
              setOpen(false);
              onChange(next);
            }}
            onCancel={() => setOpen(false)}
          />
        </PopoverContent>
      </Popover>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={`Clear ${field.name}`}
        onClick={() => onChange(null)}
      >
        <XIcon aria-hidden />
      </Button>
    </ButtonGroup>
  );
}

function Chip({
  words,
  onOpen,
  onClear,
}: {
  words: string;
  onOpen: (() => void) | undefined;
  onClear: () => void;
}) {
  return (
    <ButtonGroup className="shrink-0 max-md:hidden">
      <Button
        variant="outline"
        size="sm"
        className="font-normal"
        disabled={!onOpen}
        onClick={onOpen}
        aria-label={onOpen ? `${words}, edit in the advanced filter` : undefined}
      >
        {words}
      </Button>
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={`Clear ${words.toLowerCase()}`}
        onClick={onClear}
      >
        <XIcon aria-hidden />
      </Button>
    </ButtonGroup>
  );
}
