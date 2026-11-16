import {
  conditionsOf,
  isCondition,
  isNot,
  isOr,
  negations,
  type QueryCondition,
  type QueryFilter,
  type QueryOperator,
} from "@ofrecord/schemas/query";
import { conditionWords, type QueryWhen } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { ButtonGroup } from "@ofrecord/ui/components/button-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import { XIcon } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { partsOf, treeOfParts } from "@/lib/filter-groups";
import { counted } from "@/lib/format";
import type { ListField } from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { useValueNames } from "@/lib/value-names";
import { ConditionEditor, useValueFocus } from "./condition-editor";

/**
 * The filter's conditions as chips (docs/client/lists.md, The case list, Views, and My work, the filter bar), as Linear's filter bar
 * shows them: "Amount more than 10,000", which opens its editor, and a control that clears it. A
 * group of conditions is named by how it joins them ("Any of 2 conditions") and opens the Advanced
 * filter, where it is edited.
 */
export function ConditionChips({
  tree,
  fieldOf,
  onChange,
  onAdvanced,
}: {
  tree: QueryFilter | undefined;
  fieldOf: (key: string) => ListField | undefined;
  onChange: (tree: QueryFilter | undefined) => void;
  /** Opens the Advanced filter, where a group is edited; without it a group is only cleared. */
  onAdvanced?: (() => void) | undefined;
}) {
  const parts = partsOf(tree);
  const nameOf = useValueNames(tree ? conditionsOf(tree) : [], fieldOf);
  const when = useQueryWhen();
  const replace = (i: number, part: QueryFilter | null) =>
    onChange(treeOfParts(parts.flatMap((p, j) => (j === i ? (part ? [part] : []) : [p]))));
  return parts.map((part, i) => {
    const field = isCondition(part) ? fieldOf(part.field) : undefined;
    return field && isCondition(part) ? (
      <ConditionChip
        // biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the filter's tree, which replace() edits by place
        key={`${i}:${JSON.stringify(part)}`}
        condition={part}
        field={field}
        nameOf={nameOf}
        onChange={(next) => replace(i, next)}
      />
    ) : (
      <Chip
        // biome-ignore lint/suspicious/noArrayIndexKey: a part is its place in the filter's tree, which replace() edits by place
        key={`${i}:${JSON.stringify(part)}`}
        words={notWords(part, fieldOf, nameOf, when) ?? groupWords(part)}
        onOpen={onAdvanced}
        onClear={() => replace(i, null)}
      />
    );
  });
}

/** Each positive operator by the negative that is exactly its negation, from `negations`. */
const negated = Object.fromEntries(
  Object.entries(negations).map(([negative, positive]) => [positive, negative]),
) as Partial<Record<QueryOperator, QueryOperator>>;

/** A date's bound turned over: not before a day is on or after it, not after it on or before it. */
const notOrder: Partial<Record<QueryOperator, string>> = {
  before: "on or after",
  after: "on or before",
};

/**
 * A "not" holding one condition, named by that condition turned over: "Last change on or after
 * 5 Oct", which a drilled date bucket's start reads as (R2-20), "Stage is not Review", or else "not"
 * before its words. Null for any other part, which `groupWords` names.
 */
export function notWords(
  part: QueryFilter,
  fieldOf: (key: string) => ListField | undefined,
  nameOf: (field: ListField, value: string) => string,
  when: QueryWhen | undefined,
): string | null {
  if (!isNot(part) || !isCondition(part.not)) return null;
  const c = part.not;
  const field = fieldOf(c.field);
  if (!field) return null;
  const label = (v: string) => nameOf(field, v);
  const opposite = negated[c.op] ?? negations[c.op];
  const words = conditionWords(opposite ? { ...c, op: opposite } : c, field, label, when);
  const op = opposite ? words.op : (notOrder[c.op] ?? `not ${words.op}`);
  return [words.field, op, words.value].filter(Boolean).join(" ");
}

/** A group of conditions in words: how it joins them, and how many it holds. */
function groupWords(part: QueryFilter): string {
  const n = conditionsOf(part).length;
  const conditions = counted(n, "condition");
  if (isNot(part)) return `None of ${conditions}`;
  if (isOr(part)) return `Any of ${conditions}`;
  return isCondition(part) ? "A condition" : `All of ${conditions}`;
}

function ConditionChip({
  condition,
  field,
  nameOf,
  onChange,
}: {
  condition: QueryCondition;
  field: ListField;
  nameOf: (field: ListField, value: string) => string;
  onChange: (condition: QueryCondition | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const valueFocus = useValueFocus();
  const when = useQueryWhen();
  // Reads as words only once each value's name is in; until then, a place held and no id.
  const reading = [condition.value]
    .flat()
    .some((v) => typeof v === "string" && (v === "me" ? false : nameOf(field, v) === ""));
  const words = conditionWords(condition, field, (v) => nameOf(field, v), when);
  return (
    // Never wider than the row it sits in, its trigger giving way so its words are cut before its
    // clear; they stop at 18rem, about 20rem with the clear (web-18), and a tooltip says them
    // whole, but over its open editor (web-19).
    <CutTip words={[words.field, words.op, words.value].filter(Boolean).join(" ")} disabled={open}>
      <ButtonGroup className="max-w-full shrink-0">
        <AnchoredLayer
          open={open}
          onOpenChange={setOpen}
          trigger={
            <Button variant="outline" size="sm" className="min-w-0 max-w-72 shrink font-normal">
              <span className="truncate">
                {words.field} <span className="text-muted-foreground">{words.op}</span>{" "}
                {reading ? <span aria-hidden className="inline-block w-16" /> : words.value}
              </span>
            </Button>
          }
          title={`Filter by ${field.name}`}
          titleHidden
          initialFocus={valueFocus.initialFocus}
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
        </AnchoredLayer>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={`Clear ${field.name}`}
          onClick={() => onChange(null)}
        >
          <XIcon aria-hidden />
        </Button>
      </ButtonGroup>
    </CutTip>
  );
}

/**
 * Whether the reader's last input was a touch: a tap's press, ended by a mouse's press or move or
 * by any key, the Tab that brings focus to a chip included (re-check R2). Read across the page, as
 * a touch screen's tap also fires the mouse events a hover reads.
 */
let touching = false;
let watched = false;
function watchTouch() {
  if (watched) return;
  watched = true;
  const pointer = (event: PointerEvent) => {
    if (event.type === "pointerdown" || event.pointerType !== "touch")
      touching = event.pointerType === "touch";
  };
  document.addEventListener("pointerdown", pointer, true);
  document.addEventListener("pointermove", pointer, true);
  document.addEventListener(
    "keydown",
    () => {
      touching = false;
    },
    true,
  );
}

/**
 * A chip's whole words in a tooltip under it, `children`, its button group (quality web-19, 5):
 * shown on hover or on focus of its trigger or its clear, as `TimeTip` shows, only while its words
 * are cut, read as it would open so nothing is measured as it draws; never while `disabled`, and
 * never after a touch, which the editor serves: a closed editor gives focus back to the chip as
 * if by the keyboard, and the browser adds a hover to every tap (review S3).
 */
export function CutTip({
  words,
  disabled = false,
  children,
}: {
  words: string;
  disabled?: boolean;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLElement | null>(null);
  useEffect(watchTouch, []);
  const cut = () =>
    [...(chip.current?.querySelectorAll(".truncate") ?? [])].some(
      (span) => span.scrollWidth > span.clientWidth,
    );
  return (
    <Tooltip
      open={open && !disabled}
      disabled={disabled}
      onOpenChange={(next) => setOpen(next && !touching && cut())}
    >
      <TooltipTrigger
        // The trigger is the chip's group, not a button, so its ref is typed by what it is, and it
        // keeps the group's slot, which its buttons' corners read.
        ref={(element: HTMLElement | null) => {
          chip.current = element;
        }}
        data-slot="button-group"
        render={children}
      />
      <TooltipContent side="bottom" className="max-w-sm wrap-break-word">
        {words}
      </TooltipContent>
    </Tooltip>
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
    <CutTip words={words}>
      <ButtonGroup className="max-w-full shrink-0">
        <Button
          variant="outline"
          size="sm"
          className="min-w-0 max-w-72 shrink font-normal"
          disabled={!onOpen}
          onClick={onOpen}
          aria-label={onOpen ? `${words}, edit in the advanced filter` : undefined}
        >
          <span className="truncate">{words}</span>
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
    </CutTip>
  );
}
