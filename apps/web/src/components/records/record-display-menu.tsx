import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useId, useState } from "react";
import {
  ColumnToggles,
  DISPLAY_KEY,
  DisplayFooter,
  DisplayPopover,
  type DisplayProps,
  Row,
  type SetDefaultState,
} from "@/components/cases/display-menu";
import type { DefaultFor } from "@/components/views/confirm-default";
import { useActions } from "@/lib/actions";
import { columnKey, orderName, ordersBy, type RecordDisplay } from "@/lib/record-display";
import type { Attribute } from "@/lib/tables";

export interface RecordDisplayProps {
  display: RecordDisplay;
  onChange: (change: Partial<RecordDisplay>) => void;
  /** The Object's Attributes, not archived, in the order they were made. */
  attributes: Attribute[];
  /** The Attribute that names each record, shown as the Name column, not a column of its own. */
  naming: Attribute | undefined;
  differs: boolean;
  onReset: () => void;
  onSetDefault?: DisplayProps["onSetDefault"];
  setDefaultState?: SetDefaultState | undefined;
  defaultFor?: DefaultFor | undefined;
}

/** An order as the select names it: its sort, its Attribute, and its direction. */
const orderValue = (d: RecordDisplay) =>
  d.sort === "attribute" ? `${d.sort_attribute}|${d.direction}` : `${d.sort}|${d.direction}`;
const orderChange = (value: string): Partial<RecordDisplay> => {
  const [sort = "created", direction = "asc"] = value.split("|");
  const way = direction as "asc" | "desc";
  return sort === "created" || sort === "updated"
    ? { sort, sort_attribute: undefined, direction: way }
    : { sort: "attribute", sort_attribute: sort, direction: way };
};

/**
 * How an Object's Records are shown (docs/client/objects-and-records.md, Objects and records), the case
 * list's Display over a records list: Ordering, last changed, as made, or by an Attribute, either way, and the
 * Attributes shown as columns; each change the reader's own, Reset, and the case list's Set default
 * (`DisplayFooter`: "Set as this view's default" on a private View) on a saved View the reader may
 * change, which asks first.
 */
export function RecordDisplayMenu(props: RecordDisplayProps) {
  const { display, onChange, attributes, naming } = props;
  const id = useId();
  const ordered = attributes.filter(ordersBy);
  const [open, setOpen] = useState(false);
  // Shift V shows it from the page, as on the case list (Linear's "Show display options").
  useActions([
    {
      id: "display",
      label: "Show display options",
      keywords: ["display", "order", "sort", "columns"],
      key: DISPLAY_KEY,
      scope: "page",
      kind: "focus",
      opens: true,
      run: () => setOpen((was) => !was),
    },
  ]);
  return (
    <DisplayPopover
      open={open}
      onOpenChange={setOpen}
      words={orderName(display, attributes)}
      differs={props.differs}
      onPhone
    >
      <div className="flex flex-col gap-3 text-sm">
        <Row label="Ordering" id={`${id}-order`}>
          <NativeSelect
            id={`${id}-order`}
            size="sm"
            className="w-48"
            value={orderValue(display)}
            onChange={(event) => onChange(orderChange(event.target.value))}
          >
            <NativeSelectOption value="updated|desc">Last changed first</NativeSelectOption>
            <NativeSelectOption value="updated|asc">Last changed last</NativeSelectOption>
            <NativeSelectOption value="created|asc">Oldest first</NativeSelectOption>
            <NativeSelectOption value="created|desc">Newest first</NativeSelectOption>
            {ordered.flatMap((a) =>
              (["asc", "desc"] as const).map((direction) => (
                <NativeSelectOption
                  key={`${a.id}|${direction}`}
                  value={`${columnKey(a)}|${direction}`}
                >
                  {orderName(
                    { sort: "attribute", sort_attribute: columnKey(a), direction, columns: [] },
                    attributes,
                  )}
                </NativeSelectOption>
              )),
            )}
          </NativeSelect>
        </Row>
        <hr className="-mx-4 border-border" />
        <ColumnToggles
          choices={attributes
            .filter((a) => a.id !== naming?.id)
            .map((a) => [columnKey(a), a.name] as const)}
          shown={display.columns}
          onChange={(columns) => onChange({ columns })}
        />
        <DisplayFooter {...props} chose="The order and columns you chose" />
      </div>
    </DisplayPopover>
  );
}
