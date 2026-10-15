import { caseColumns, finishedWindows } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { SlidersHorizontalIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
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

function Row({ label, id, children }: { label: string; id: string; children: ReactNode }) {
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
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-muted-foreground">Columns</legend>
        <div className="flex flex-wrap gap-1">
          {[
            ...caseColumns.map((c) => [c, columnNames[c]] as const),
            ...fields.filter((f) => f.attribute).map((f) => [f.key, f.name] as const),
          ].map(([key, words]) => (
            <Toggle
              key={key}
              size="sm"
              variant="outline"
              pressed={display.columns.includes(key)}
              onPressedChange={(on) =>
                onChange({
                  columns: on
                    ? [...display.columns, key]
                    : display.columns.filter((c) => c !== key),
                })
              }
              className="h-11 rounded-full px-2.5 text-xs font-normal text-muted-foreground aria-pressed:border-transparent aria-pressed:text-foreground md:h-7"
            >
              {words}
            </Toggle>
          ))}
        </div>
      </fieldset>
      {(props.differs || props.onSetDefault) && (
        <div className="flex justify-end gap-2 border-t pt-3">
          {props.differs && (
            <Button variant="ghost" size="sm" onClick={props.onReset} touch>
              Reset
            </Button>
          )}
          {props.differs && props.onSetDefault && (
            <SetDefault onConfirm={props.onSetDefault} whom={props.defaultFor} />
          )}
        </div>
      )}
    </div>
  );
}

/** Set default for everyone, which asks first, naming whom it changes. */
function SetDefault({
  onConfirm,
  whom,
}: {
  onConfirm: () => void;
  whom: DisplayProps["defaultFor"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} touch>
        Set default for everyone
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Set this display as the default?</DialogTitle>
            <DialogDescription>
              The order, grouping, columns, and finished cases you chose become the view's own for{" "}
              {whom?.whom ?? "everyone who opens it"}. Anyone who changed theirs keeps their own.
              {whom?.shared && " The change is recorded in the audit log."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" touch />}>Cancel</DialogClose>
            <Button
              touch
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Set as default
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
  const words = orderWords(props.display, name);
  return (
    <Popover {...(open === undefined ? {} : { open })} onOpenChange={onOpenChange}>
      <PopoverTrigger
        id="display"
        aria-keyshortcuts={DISPLAY_KEY.aria}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground max-md:hidden"
          />
        }
      >
        <SlidersHorizontalIcon aria-hidden />
        Display · {words}
        {props.differs && (
          <span
            role="img"
            aria-label="Your own display"
            className="size-1.5 rounded-full bg-foreground"
          />
        )}
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Display" className="w-96">
        <DisplayPanel {...props} />
      </PopoverContent>
    </Popover>
  );
}
