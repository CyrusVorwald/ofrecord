import {
  allOf,
  isAnd,
  isCondition,
  type QueryCondition,
  type QueryFilter,
} from "@ofrecord/schemas/query";
import { conditionWords } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { ButtonGroup } from "@ofrecord/ui/components/button-group";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { XIcon } from "lucide-react";
import { useState } from "react";
import type { ListField } from "@/lib/query-fields";
import { ConditionEditor } from "./condition-editor";

/** The parts of a tree joined at its top, each a chip. */
export const partsOf = (tree: QueryFilter | undefined): QueryFilter[] =>
  tree === undefined ? [] : isAnd(tree) ? [...tree.and] : [tree];

/** The tree with its parts, none left as no tree. */
export const treeOfParts = (parts: QueryFilter[]): QueryFilter | undefined =>
  parts.length === 0 ? undefined : allOf(...parts);

/**
 * The filter's conditions as chips (docs/client-architecture.md, Filters), as Linear's filter bar
 * shows them: "Amount more than 10,000", which opens its editor, and a control that clears it. A
 * part the editor cannot show, a group of any of several, is named and cleared whole.
 */
export function ConditionChips({
  tree,
  fieldOf,
  label,
  onChange,
}: {
  tree: QueryFilter | undefined;
  fieldOf: (key: string) => ListField | undefined;
  /** A value's name: a person's, a Record's. */
  label?: (value: string) => string;
  onChange: (tree: QueryFilter | undefined) => void;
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
        words="Advanced condition"
        onClear={() => replace(i, null)}
      />
    );
  });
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
  const optionLabel = (v: string) =>
    field.options?.find((o) => o.id === v)?.label ?? label?.(v) ?? v;
  const words = conditionWords(condition, field, optionLabel);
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
        <PopoverContent align="start" aria-label={`Filter by ${field.name}`} className="w-auto">
          <ConditionEditor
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

function Chip({ words, onClear }: { words: string; onClear: () => void }) {
  return (
    <ButtonGroup className="shrink-0 max-md:hidden">
      <Button variant="outline" size="sm" className="font-normal" disabled>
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
