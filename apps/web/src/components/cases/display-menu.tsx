import { caseColumns, finishedWindows } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { cn } from "@ofrecord/ui/lib/utils";
import { SlidersHorizontalIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { ConfirmDefault, type DefaultFor } from "@/components/views/confirm-default";
import { bind } from "@/lib/actions";
import { type ListDisplay, orders, orderWords } from "@/lib/case-list";
import { setDefaultLabel } from "@/lib/display";
import type { ListField } from "@/lib/query-fields";

/**
 * How the case list is shown (docs/client/lists.md, Display), as Linear's Display options
 * are: grouping and sub-grouping, ordering, which ended cases it keeps, the instant it is read
 * at, and the columns beside the title. Each change is the reader's own, over the View's default;
 * a dot on the button says theirs differs, and the panel offers Reset and, to whoever may change
 * the View, Set default for everyone, which asks first, naming whom it changes, as Linear's "Save
 * current view display options as default" does.
 */
export interface DisplayProps {
  display: ListDisplay;
  onChange: (change: Partial<ListDisplay>) => void;
  /** The reader's display differs from the View's. */
  differs: boolean;
  onReset: () => void;
  /**
   * Makes the reader's display the View's for everyone, `then` once the server agreed; absent where
   * they may not.
   */
  onSetDefault?: ((then: () => void) => void) | undefined;
  /** That write: out, its refusal, and forgetting the refusal as the question is asked again. */
  setDefaultState?: SetDefaultState | undefined;
  /**
   * Whom a new default changes, as the confirmation says ("everyone who opens Open purchases in
   * Purchasing"), and whether the View is shared, which the audit log records a change of.
   */
  defaultFor?: DefaultFor | undefined;
  fields: ListField[];
}

const groupNames: Record<string, string> = {
  none: "No grouping",
  process: "Process",
  final_state: "State",
  stage: "Stage",
  timeliness: "Timeliness",
  waiting_on: "Waiting on",
};
const finishedNames: Record<(typeof finishedWindows)[number], string> = {
  all: "All",
  past_week: "Past week",
  past_month: "Past month",
  none: "None",
};
const columnNames: Record<(typeof caseColumns)[number], string> = {
  number: "Number",
  process: "Process",
  stage: "Stages",
  open_requirements: "Steps",
  waiting_on: "Waiting on",
  due: "Due",
  started: "Started",
  updated: "Last change",
};

/** Fields a list groups by: a closed set, one value or several, a Case shown in each of its groups. */
const groupable = (f: ListField) =>
  f.attribute !== undefined && ["choice", "yes_no", "reference", "person"].includes(f.kind);
/** Fields a list orders by: one number, date, or time. */
const orderable = (f: ListField) =>
  f.attribute !== undefined && !f.many && ["number", "date", "instant"].includes(f.kind);

/** A grouping as the select names it: a built-in one, or `attribute:<id>`. */
const groupValue = (group: string, attribute: string | undefined) =>
  group === "attribute" ? (attribute ?? "") : group;
const groupChange = (value: string, sub: boolean): Partial<ListDisplay> => {
  const attribute = value.startsWith("attribute:");
  const group = (attribute ? "attribute" : value) as ListDisplay["group"];
  return sub
    ? value === ""
      ? { sub_group: undefined, sub_group_attribute: undefined }
      : { sub_group: group, sub_group_attribute: attribute ? value : undefined }
    : {
        group,
        group_attribute: attribute ? value : undefined,
        ...(value === "none" ? { sub_group: undefined, sub_group_attribute: undefined } : {}),
      };
};

/** An order as the select names it: its sort and direction, an Attribute's by key. */
const orderValue = (d: ListDisplay) =>
  d.sort === "attribute" ? `${d.sort_attribute}|${d.direction}` : `${d.sort}|${d.direction}`;
const orderChange = (value: string): Partial<ListDisplay> => {
  const [sort = "updated", direction = "desc"] = value.split("|");
  const attribute = sort.startsWith("attribute:");
  return {
    sort: (attribute ? "attribute" : sort) as ListDisplay["sort"],
    sort_attribute: attribute ? sort : undefined,
    direction: direction as ListDisplay["direction"],
  };
};

export function Row({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <Field orientation="horizontal" className="items-center justify-between gap-3">
      <FieldLabel htmlFor={id} className="shrink-0 font-normal text-muted-foreground">
        {label}
      </FieldLabel>
      {children}
    </Field>
  );
}

/** A select of `choices`, each a value and its words. */
function Choice({
  id,
  value,
  choices,
  onChange,
  disabled = false,
}: {
  id: string;
  value: string;
  choices: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <NativeSelect
      id={id}
      size="sm"
      className="w-40"
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {choices.map(([v, words]) => (
        <NativeSelectOption key={v} value={v}>
          {words}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** The display's controls, in the popover on a wide screen and in the sheet on a phone. */
function DisplayPanel(props: DisplayProps) {
  const { display, onChange, fields } = props;
  const id = useId();
  const groups = fields.filter(groupable);
  const ordered = fields.filter(orderable);
  const groupOptions = (sub: boolean) => [
    ...(sub ? [["", "No sub-grouping"] as const] : []),
    ...Object.entries(groupNames).filter(([k]) => !(sub && k === "none")),
    ...groups.map((f) => [f.key, f.name] as const),
  ];
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Row label="Grouping" id={`${id}-group`}>
        <Choice
          id={`${id}-group`}
          value={groupValue(display.group, display.group_attribute)}
          choices={groupOptions(false)}
          onChange={(value) => onChange(groupChange(value, false))}
        />
      </Row>
      <Row label="Sub-grouping" id={`${id}-sub`}>
        <Choice
          id={`${id}-sub`}
          disabled={display.group === "none"}
          value={
            display.sub_group ? groupValue(display.sub_group, display.sub_group_attribute) : ""
          }
          choices={groupOptions(true)}
          onChange={(value) => onChange(groupChange(value, true))}
        />
      </Row>
      <Row label="Ordering" id={`${id}-order`}>
        <NativeSelect
          id={`${id}-order`}
          size="sm"
          className="w-40"
          value={orderValue(display)}
          onChange={(event) => onChange(orderChange(event.target.value))}
        >
          {orders.map((o) => (
            <NativeSelectOption key={o.words} value={`${o.sort}|${o.direction}`}>
              {o.words}
            </NativeSelectOption>
          ))}
          {ordered.flatMap((f) =>
            (["asc", "desc"] as const).map((direction) => (
              <NativeSelectOption key={`${f.key}|${direction}`} value={`${f.key}|${direction}`}>
                {orderWords(
                  { ...display, sort: "attribute", sort_attribute: f.key, direction },
                  () => f.name,
                )}
              </NativeSelectOption>
            )),
          )}
        </NativeSelect>
      </Row>
      <hr className="-mx-4 border-border" />
      <Row label="Ended cases" id={`${id}-finished`}>
        <NativeSelect
          id={`${id}-finished`}
          size="sm"
          className="w-40"
          value={display.finished}
          onChange={(event) =>
            onChange({ finished: event.target.value as ListDisplay["finished"] })
          }
        >
          {finishedWindows.map((w) => (
            <NativeSelectOption key={w} value={w}>
              {finishedNames[w]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Row>
      <hr className="-mx-4 border-border" />
      <ColumnToggles
        choices={[
          ...caseColumns.map((c) => [c, columnNames[c]] as const),
          ...fields.filter((f) => f.attribute).map((f) => [f.key, f.name] as const),
        ]}
        shown={display.columns}
        onChange={(columns) => onChange({ columns })}
      />
      <DisplayFooter {...props} />
    </div>
  );
}

/** The columns as toggles, each key and its words, a list's own columns or an Object's Attributes. */
export function ColumnToggles({
  choices,
  shown,
  onChange,
}: {
  choices: readonly (readonly [string, string])[];
  shown: readonly string[];
  onChange: (columns: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-muted-foreground">Columns</legend>
      <div className="flex flex-wrap gap-1">
        {choices.map(([key, words]) => (
          <Toggle
            key={key}
            size="sm"
            variant="outline"
            pressed={shown.includes(key)}
            onPressedChange={(on) =>
              onChange(on ? [...shown, key] : shown.filter((c) => c !== key))
            }
            className="h-7 rounded-full px-2.5 text-xs font-normal text-muted-foreground aria-pressed:border-transparent aria-pressed:text-foreground pointer-coarse:h-11"
          >
            {words}
          </Toggle>
        ))}
      </div>
    </fieldset>
  );
}

/** Set default's write: whether it is out, its refusal, and the reset that forgets it. */
export interface SetDefaultState {
  pending: boolean;
  error: Error | null;
  reset: () => void;
}

/** Reset, and Set default for everyone, while the reader's display differs from the View's. */
export function DisplayFooter(
  props: Pick<
    DisplayProps,
    "differs" | "onReset" | "onSetDefault" | "setDefaultState" | "defaultFor"
  > & {
    /** What the confirmation says was chosen. */
    chose?: string;
  },
) {
  if (!props.differs) return null;
  return (
    <div className="flex justify-end gap-2 border-t pt-3">
      <Button variant="ghost" size="sm" onClick={props.onReset} touch>
        Reset
      </Button>
      {props.onSetDefault && (
        <SetDefault
          onConfirm={props.onSetDefault}
          state={props.setDefaultState}
          whom={props.defaultFor}
          chose={props.chose}
        />
      )}
    </div>
  );
}

/**
 * Set default for everyone, which asks first, naming whom it changes, and waits for the server: the
 * question says "Sending" while the write is out and a refusal inside it, and closes once the
 * server agreed; asked again, the last refusal is gone (the Insights pane's, `list-insights.tsx`).
 */
function SetDefault({
  onConfirm,
  state,
  whom,
  chose = "The order, grouping, columns, and ended cases you chose",
}: {
  onConfirm: (then: () => void) => void;
  state: SetDefaultState | undefined;
  whom: DisplayProps["defaultFor"];
  chose?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          state?.reset();
          setOpen(true);
        }}
        touch
      >
        {setDefaultLabel(whom?.shared)}
      </Button>
      <ConfirmDefault
        open={open}
        onOpenChange={setOpen}
        what="display"
        chose={chose}
        whom={whom}
        pending={state?.pending ?? false}
        error={state?.error}
        onConfirm={() => onConfirm(() => setOpen(false))}
      />
    </>
  );
}

/** The key that shows and hides the display options, as Linear's Shift V does. */
export const DISPLAY_KEY = bind("V", { shift: true });

/** The Display button and its popover; its name says the order, and a dot says the display is the reader's own. */
export function DisplayMenu({
  open,
  onOpenChange,
  onPhone = false,
  ...props
}: DisplayProps & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shown below 768 px too, where the case list's Filter no longer holds it (RL-17). */
  onPhone?: boolean;
}) {
  const name = (key: string) => props.fields.find((f) => f.key === key)?.name ?? "Attribute";
  return (
    <DisplayPopover
      open={open}
      onOpenChange={onOpenChange}
      words={orderWords(props.display, name)}
      differs={props.differs}
      onPhone={onPhone}
    >
      <DisplayPanel {...props} />
    </DisplayPopover>
  );
}

/**
 * The Display button, whose name says the order and whose dot says the display is the reader's
 * own, and its popover, for any list's display panel.
 */
export function DisplayPopover({
  open,
  onOpenChange,
  words,
  differs,
  onPhone = false,
  children,
}: {
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  words: string;
  differs: boolean;
  /** Shown on a phone too, where a list has no sheet of its own for its display (a records list). */
  onPhone?: boolean;
  children: ReactNode;
}) {
  // Open as the caller says (Shift V), else as it was last opened or closed.
  const [shown, setShown] = useState(false);
  const isOpen = open ?? shown;
  const change = (next: boolean) => {
    setShown(next);
    onOpenChange?.(next);
  };
  return (
    <AnchoredLayer
      open={isOpen}
      onOpenChange={change}
      trigger={
        <Button
          id="display"
          aria-keyshortcuts={DISPLAY_KEY.aria}
          variant="ghost"
          size="sm"
          touch
          // Its order's words are cut before a toolbar beside a pane overflows (review R3-3); on
          // a phone it is its icon, so the toolbar keeps one line (RL-17).
          className={cn(
            "ml-auto min-w-24 shrink text-muted-foreground max-md:min-w-11",
            !onPhone && "max-md:hidden",
          )}
        >
          <SlidersHorizontalIcon aria-hidden />
          <span className="truncate max-md:sr-only">Display · {words}</span>
          {differs && (
            <span
              role="img"
              aria-label="Your own display"
              className="size-1.5 rounded-full bg-foreground"
            />
          )}
        </Button>
      }
      title="Display"
      titleHidden
      align="end"
      wide
    >
      {children}
    </AnchoredLayer>
  );
}
