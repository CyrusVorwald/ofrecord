import { caseColumns, finishedWindows } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { cn } from "@ofrecord/ui/lib/utils";
import { SlidersHorizontalIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { ConfirmDefault } from "@/components/views/confirm-default";
import { bind } from "@/lib/actions";
import { type ListDisplay, orders, orderWords } from "@/lib/case-list";
import type { ListField } from "@/lib/query-fields";

/**
 * How the case list is shown (docs/client-architecture.md, Display), as Linear's Display options
 * are: grouping and sub-grouping, ordering, which finished cases it keeps, the instant it is read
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
  /** Makes the reader's display the View's for everyone; absent where they may not. */
  onSetDefault?: (() => void) | undefined;
  /**
   * Whom a new default changes, as the confirmation says ("everyone who opens Open purchases in
   * Purchasing"), and whether the View is shared, which the audit log records a change of.
   */
  defaultFor?: { whom: string; shared: boolean } | undefined;
  fields: ListField[];
  asOf: string | undefined;
  onAsOf: (asOf: string | undefined) => void;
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
  open_requirements: "Requirements",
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

/** The instant a list is read at, as a date and time field holds it in the reader's zone. */
const localOf = (iso: string | undefined) => {
  if (!iso) return "";
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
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
export function DisplayPanel(props: DisplayProps) {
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
      <Row label="Finished cases" id={`${id}-finished`}>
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
      <Row label="As of" id={`${id}-as-of`}>
        <div className="flex items-center gap-1">
          <Input
            id={`${id}-as-of`}
            type="datetime-local"
            value={localOf(props.asOf)}
            onChange={(event) =>
              props.onAsOf(
                event.target.value ? new Date(event.target.value).toISOString() : undefined,
              )
            }
            className="h-11 w-48 md:h-7"
          />
          {props.asOf && (
            <Button variant="ghost" size="sm" onClick={() => props.onAsOf(undefined)} touch>
              Now
            </Button>
          )}
        </div>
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
            className="h-11 rounded-full px-2.5 text-xs font-normal text-muted-foreground aria-pressed:border-transparent aria-pressed:text-foreground md:h-7"
          >
            {words}
          </Toggle>
        ))}
      </div>
    </fieldset>
  );
}

/** Reset, and Set default for everyone, while the reader's display differs from the View's. */
export function DisplayFooter(
  props: Pick<DisplayProps, "differs" | "onReset" | "onSetDefault" | "defaultFor"> & {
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
        <SetDefault onConfirm={props.onSetDefault} whom={props.defaultFor} chose={props.chose} />
      )}
    </div>
  );
}

/** Set default for everyone, which asks first, naming whom it changes. */
function SetDefault({
  onConfirm,
  whom,
  chose = "The order, grouping, columns, and finished cases you chose",
}: {
  onConfirm: () => void;
  whom: DisplayProps["defaultFor"];
  chose?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} touch>
        Set default for everyone
      </Button>
      <ConfirmDefault
        open={open}
        onOpenChange={setOpen}
        what="display"
        chose={chose}
        whom={whom}
        onConfirm={onConfirm}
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
  ...props
}: DisplayProps & { open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const name = (key: string) => props.fields.find((f) => f.key === key)?.name ?? "Attribute";
  return (
    <DisplayPopover
      open={open}
      onOpenChange={onOpenChange}
      words={orderWords(props.display, name)}
      differs={props.differs}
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
  return (
    <Popover {...(open === undefined ? {} : { open })} onOpenChange={onOpenChange}>
      <PopoverTrigger
        id="display"
        aria-keyshortcuts={DISPLAY_KEY.aria}
        render={
          <Button
            variant="ghost"
            size="sm"
            className={cn("ml-auto text-muted-foreground", !onPhone && "max-md:hidden")}
          />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
        Display · {words}
        {differs && (
          <span
            role="img"
            aria-label="Your own display"
            className="size-1.5 rounded-full bg-foreground"
          />
        )}
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Display" className="w-96 max-md:w-80">
        {children}
      </PopoverContent>
    </Popover>
  );
}
