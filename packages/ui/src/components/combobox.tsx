"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { Button } from "@ofrecord/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@ofrecord/ui/components/input-group";
import { useAtOpen, useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { belowMd } from "@ofrecord/ui/hooks/use-media-query";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { useVisualViewport } from "@ofrecord/ui/hooks/use-visual-viewport";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import * as React from "react";

/** The field input a phone's sheet holds, as its field drew it: its props, minus the field's own. */
type FieldInput = Omit<ComboboxPrimitive.Input.Props, "id" | "className">;

/**
 * What the root tells its parts: whether its popup is a phone's sheet, and how a field in the form
 * gives the sheet its input and chips, which it sets once it has drawn, never while rendering.
 */
const SheetContext = React.createContext<{
  phoneSheet: boolean;
  sheeted: boolean;
  setField: (field: FieldInput | null) => void;
  /** A chips field's chips, drawn again above the sheet's input so the chosen show there too. */
  setChips: (chips: React.ReactNode) => void;
}>({ phoneSheet: false, sheeted: false, setField: () => {}, setChips: () => {} });

/** What the field gave the sheet to draw: its input, and a chips field's chips. Read by the sheet alone. */
const SheetField = React.createContext<{ field: FieldInput | null; chips: React.ReactNode }>({
  field: null,
  chips: undefined,
});

/** Whether two sets of props hold the same values, each compared by identity. */
function sameProps(a: object | null, b: object | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => Object.is(a[k as keyof typeof a], b[k as keyof typeof b]))
  );
}

/** Whether a part is drawn inside the popup, where an input is the sheet's own. */
const InPopup = React.createContext(false);

/**
 * A combobox, the primitive's root. Below 768 px its popup is a bottom sheet with a history entry
 * of its own, as a menu's is (CT-7, `useLayerEntry`): Back, Escape and the backdrop close it, and a
 * value chosen is made once the entry is popped, so a choice that changes the address pushes from
 * the page's own entry; one of several (`multiple`) is made at once and the sheet stays. A field
 * whose input sits in the form (`ComboboxInput` outside the popup) shows, on a phone, a control of
 * the field's size with the value chosen, and the sheet holds the input at its top, so the sheet
 * never covers the field being typed in or sits under the keyboard. The sheet is the whole visible
 * screen, sized from the visual viewport as a form's sheet is, its search at its top and its list
 * scrolling under it, as iOS's pickers and Linear's selects are, so the keyboard covers neither the
 * search nor the first options; a field of chips shows them above the search. The tap that opens it
 * focuses an input at once, so iOS raises the keyboard on that tap, and the search takes the focus
 * and the keyboard as it appears. `phoneSheet={false}` keeps the popup anchored on a phone too.
 */
function Combobox<Value, Multiple extends boolean | undefined = false, Item = Value>({
  phoneSheet = true,
  open,
  onOpenChange,
  onValueChange,
  ...props
}: ComboboxPrimitive.Root.Props<Value, Multiple, Item> & { phoneSheet?: boolean }) {
  const [field, setFieldState] = React.useState<FieldInput | null>(null);
  const [chips, setChips] = React.useState<React.ReactNode>(undefined);
  // A field sets what it gives after each of its renders; the same props again set nothing, so the
  // root is not drawn again for nothing. The last given is read in the setter alone.
  const given = React.useRef<FieldInput | null>(null);
  const setField = React.useCallback((next: FieldInput | null) => {
    if (sameProps(given.current, next)) return;
    given.current = next;
    setFieldState(next);
  }, []);
  const keyboard = React.useRef<HTMLInputElement | null>(null);
  // Open as the caller says, else as it last opened or closed, so Back can close it.
  const [shown, setShown] = React.useState(false);
  const isOpen = open ?? shown;
  // A sheet or not is decided as it opens, so a turned phone keeps it and its entry.
  const mobile = useIsMobile();
  const sheeted = useAtOpen(isOpen, phoneSheet && mobile);
  useVisualViewport(sheeted && isOpen);
  const change = (next: boolean, details: ComboboxPrimitive.Root.ChangeEventDetails) => {
    // In the tap itself, an input takes focus, so iOS raises its keyboard now; the sheet's search
    // takes it over as it appears (an input to an input keeps the keyboard up).
    if (next && phoneSheet && window.matchMedia(belowMd).matches)
      keyboard.current?.focus({ preventScroll: true });
    setShown(next);
    onOpenChange?.(next, details);
  };
  const sheet = useLayerEntry(sheeted && isOpen, () =>
    change(false, { reason: "none" } as unknown as ComboboxPrimitive.Root.ChangeEventDetails),
  );
  // One of several is chosen in place, the sheet staying for the next.
  const holds = sheeted && !props.multiple;
  return (
    // The setters are stable, so a part that sets them is not drawn again by its own setting.
    <SheetContext.Provider
      value={React.useMemo(
        () => ({ phoneSheet, sheeted, setField, setChips }),
        [phoneSheet, sheeted, setField],
      )}
    >
      <SheetField.Provider value={{ field, chips }}>
        {phoneSheet && (
          <input
            ref={keyboard}
            aria-hidden
            tabIndex={-1}
            data-slot="combobox-keyboard"
            // 16 px, so iOS does not zoom the page as it takes focus (no viewport zoom lock, PH-4).
            className="pointer-events-none fixed top-0 left-0 size-px text-base opacity-0"
          />
        )}
        <ComboboxPrimitive.Root
          open={isOpen}
          onOpenChange={change}
          {...(onValueChange
            ? {
                onValueChange: ((value, details) =>
                  holds
                    ? sheet.hold(() => onValueChange(value, details))
                    : onValueChange(value, details)) as typeof onValueChange,
              }
            : {})}
          {...props}
        />
      </SheetField.Provider>
    </SheetContext.Provider>
  );
}

function ComboboxValue({ ...props }: ComboboxPrimitive.Value.Props) {
  return <ComboboxPrimitive.Value data-slot="combobox-value" {...props} />;
}

function ComboboxTrigger({ className, children, ...props }: ComboboxPrimitive.Trigger.Props) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cn("[&_svg:not([class*='size-'])]:size-4", className)}
      {...props}
    >
      {children}
      <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />
    </ComboboxPrimitive.Trigger>
  );
}

function ComboboxClear({ className, ...props }: ComboboxPrimitive.Clear.Props) {
  return (
    <ComboboxPrimitive.Clear
      data-slot="combobox-clear"
      render={<InputGroupButton variant="ghost" size="icon-xs" />}
      className={cn(className)}
      {...props}
    >
      <XIcon className="pointer-events-none" />
    </ComboboxPrimitive.Clear>
  );
}

function ComboboxInput({
  className,
  children,
  disabled = false,
  showTrigger = true,
  showClear = false,
  label,
  ...props
}: ComboboxPrimitive.Input.Props & {
  showTrigger?: boolean;
  showClear?: boolean;
  /** Its name in a phone's sheet, where the field's own label is not beside it. */
  label?: string | undefined;
}) {
  const sheet = React.useContext(SheetContext);
  const inPopup = React.useContext(InPopup);
  const gives = sheet.sheeted && !inPopup;
  // The sheet draws the input at its top with what the field gave it (`ComboboxContent`).
  React.useLayoutEffect(() => {
    if (!gives) return;
    const { id: _id, autoFocus: _autoFocus, ...rest } = props;
    sheet.setField({ ...rest, disabled, "aria-label": label ?? props["aria-label"], children });
  });
  if (gives) {
    const { id, autoFocus, placeholder } = props;
    return (
      <FieldTrigger
        id={id}
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder}
        className={className}
        aria-label={props["aria-label"]}
        aria-invalid={props["aria-invalid"]}
        aria-describedby={props["aria-describedby"]}
        aria-required={props["aria-required"]}
      />
    );
  }
  return (
    <InputGroup className={cn("w-auto", className)}>
      <ComboboxPrimitive.Input render={<InputGroupInput disabled={disabled} />} {...props} />
      <InputGroupAddon align="inline-end">
        {showTrigger && (
          <InputGroupButton
            size="icon-xs"
            variant="ghost"
            render={<ComboboxTrigger />}
            data-slot="input-group-button"
            className="group-has-data-[slot=combobox-clear]/input-group:hidden data-pressed:bg-transparent"
            disabled={disabled}
          />
        )}
        {showClear && <ComboboxClear disabled={disabled} />}
      </InputGroupAddon>
      {children}
    </InputGroup>
  );
}

/**
 * A field's control on a phone, in its input's place: the value chosen, or the placeholder while
 * none is, 44 px tall; a press opens the sheet that holds the input.
 */
function FieldTrigger({
  placeholder,
  className,
  ...props
}: ComboboxPrimitive.Trigger.Props & { placeholder?: string | undefined }) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-field-trigger"
      className={cn(
        "flex h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:focus-visible:ring-destructive dark:aria-invalid:focus-visible:ring-destructive dark:bg-input/30",
        className,
      )}
      {...props}
    >
      <span
        data-placeholder={placeholder}
        className="min-w-0 flex-1 truncate empty:before:text-muted-foreground empty:before:content-[attr(data-placeholder)]"
      >
        <ComboboxPrimitive.Value />
      </span>
      <ChevronDownIcon aria-hidden className="pointer-events-none size-4 text-muted-foreground" />
    </ComboboxPrimitive.Trigger>
  );
}

/** The input a phone's sheet holds for a field drawn in the form: at the sheet's top. */
function SheetInput() {
  const { field, chips } = React.useContext(SheetField);
  // A field of chips: the chosen, each removable, then the search, as the field draws them.
  if (chips !== undefined) return <ComboboxChips className="m-2 shrink-0">{chips}</ComboboxChips>;
  return field && <ComboboxInput showTrigger={false} {...field} />;
}

function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  phoneSheet: asked,
  children,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    "side" | "align" | "sideOffset" | "alignOffset" | "anchor"
  > & { phoneSheet?: boolean }) {
  const sheet = React.useContext(SheetContext);
  const phoneSheet = asked ?? sheet.phoneSheet;
  return (
    <ComboboxPrimitive.Portal>
      {phoneSheet && (
        <ComboboxPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay md:hidden" />
      )}
      <ComboboxPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className={cn(
          "isolate z-50",
          phoneSheet &&
            "max-md:fixed! max-md:inset-x-0! max-md:top-vv! max-md:bottom-auto! max-md:h-vv max-md:transform-none!",
        )}
      >
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          data-chips={!!anchor}
          data-phone-sheet={phoneSheet || undefined}
          className={cn(
            "group/combobox-content relative max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-[calc(var(--anchor-width)+--spacing(7))] origin-(--transform-origin) overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[chips=true]:min-w-(--anchor-width) data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 *:data-[slot=input-group]:m-1 *:data-[slot=input-group]:mb-0 *:data-[slot=input-group]:h-8 *:data-[slot=input-group]:border-input/30 *:data-[slot=input-group]:bg-input/30 *:data-[slot=input-group]:shadow-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            // Below 768 px (CT-7, review M3): the whole visible screen, sized from the visual
            // viewport so the keyboard never covers it, its search pinned at its top and its list
            // filling the rest and scrolling, its options 44 px; it slides up from the foot.
            "max-md:data-phone-sheet:flex max-md:data-phone-sheet:h-full max-md:data-phone-sheet:max-h-none max-md:data-phone-sheet:w-full max-md:data-phone-sheet:max-w-none max-md:data-phone-sheet:min-w-0 max-md:data-phone-sheet:flex-col max-md:data-phone-sheet:rounded-none max-md:data-phone-sheet:pb-safe max-md:data-phone-sheet:*:data-[slot=input-group]:m-2 max-md:data-phone-sheet:*:data-[slot=input-group]:h-11 max-md:data-phone-sheet:*:data-[slot=input-group]:shrink-0 max-md:data-phone-sheet:**:data-[slot=combobox-list]:max-h-none max-md:data-phone-sheet:**:data-[slot=combobox-list]:min-h-0 max-md:data-phone-sheet:**:data-[slot=combobox-list]:flex-1 max-md:data-phone-sheet:**:data-[slot=combobox-item]:min-h-11 max-md:data-phone-sheet:duration-250 max-md:data-phone-sheet:data-open:fade-in-100 max-md:data-phone-sheet:data-open:zoom-in-100 max-md:data-phone-sheet:data-open:slide-in-from-bottom max-md:data-phone-sheet:data-closed:fade-out-100 max-md:data-phone-sheet:data-closed:zoom-out-100 max-md:data-phone-sheet:data-closed:slide-out-to-bottom",
            className,
          )}
          {...props}
        >
          <InPopup.Provider value={true}>
            {sheet.sheeted && <SheetInput />}
            {children}
          </InPopup.Provider>
        </ComboboxPrimitive.Popup>
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn(
        "no-scrollbar max-h-[min(calc(--spacing(72)---spacing(9)),calc(var(--available-height)---spacing(9)))] scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:p-0",
        className,
      )}
      {...props}
    />
  );
}

function ComboboxItem({ className, children, ...props }: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-md py-1 pr-8 pl-1.5 text-sm max-md:text-base outline-hidden pointer-coarse:min-h-11 select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator
        render={
          <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />
        }
      >
        <CheckIcon className="pointer-events-none" />
      </ComboboxPrimitive.ItemIndicator>
    </ComboboxPrimitive.Item>
  );
}

function ComboboxGroup({ className, ...props }: ComboboxPrimitive.Group.Props) {
  return (
    <ComboboxPrimitive.Group data-slot="combobox-group" className={cn(className)} {...props} />
  );
}

function ComboboxLabel({ className, ...props }: ComboboxPrimitive.GroupLabel.Props) {
  return (
    <ComboboxPrimitive.GroupLabel
      data-slot="combobox-label"
      className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

function ComboboxCollection({ ...props }: ComboboxPrimitive.Collection.Props) {
  return <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />;
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn(
        "hidden w-full justify-center py-2 text-center text-sm text-muted-foreground group-data-empty/combobox-content:flex",
        className,
      )}
      {...props}
    />
  );
}

function ComboboxSeparator({ className, ...props }: ComboboxPrimitive.Separator.Props) {
  return (
    <ComboboxPrimitive.Separator
      data-slot="combobox-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function ComboboxChips({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof ComboboxPrimitive.Chips> & ComboboxPrimitive.Chips.Props) {
  const sheet = React.useContext(SheetContext);
  const inPopup = React.useContext(InPopup);
  React.useLayoutEffect(() => {
    if (sheet.sheeted && !inPopup) sheet.setChips(props.children as React.ReactNode);
  });
  return (
    <ComboboxPrimitive.Chips
      data-slot="combobox-chips"
      className={cn(
        "flex min-h-8 flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent bg-clip-padding px-2.5 py-1 text-sm transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20 has-data-[slot=combobox-chip]:px-1 pointer-coarse:gap-3 dark:bg-input/30 dark:has-aria-invalid:border-destructive/50 dark:has-aria-invalid:ring-destructive/40 has-aria-invalid:focus-within:ring-destructive dark:has-aria-invalid:focus-within:ring-destructive",
        className,
      )}
      {...props}
    />
  );
}

/** A chip with a remove button names it (`removeLabel`, as "Remove Budget"); one without has none. */
type ChipRemove =
  | { showRemove?: true; removeLabel: string }
  | { showRemove: false; removeLabel?: never };

function ComboboxChip({
  className,
  children,
  showRemove = true,
  removeLabel,
  ...props
}: ComboboxPrimitive.Chip.Props & ChipRemove) {
  return (
    <ComboboxPrimitive.Chip
      data-slot="combobox-chip"
      className={cn(
        "flex h-[calc(--spacing(5.25))] w-fit items-center justify-center gap-1 rounded-sm bg-muted px-1.5 text-xs font-medium whitespace-nowrap text-foreground has-disabled:pointer-events-none has-disabled:cursor-not-allowed has-disabled:opacity-50 has-data-[slot=combobox-chip-remove]:pr-0 pointer-coarse:h-8",
        className,
      )}
      {...props}
    >
      {children}
      {showRemove && (
        // -inset-1.75 (7 px) from the padding box, inside the 1 px border, makes 44 px; 1.5 would
        // make 42 (combobox.touch.test.tsx).
        <ComboboxPrimitive.ChipRemove
          render={<Button variant="ghost" size="icon-xs" />}
          className="relative -ml-1 opacity-50 hover:opacity-100 pointer-coarse:size-8 pointer-coarse:after:absolute pointer-coarse:after:-inset-1.75"
          aria-label={removeLabel}
          data-slot="combobox-chip-remove"
        >
          <XIcon className="pointer-events-none" />
        </ComboboxPrimitive.ChipRemove>
      )}
    </ComboboxPrimitive.Chip>
  );
}

function ComboboxChipsInput({
  className,
  label,
  ...props
}: ComboboxPrimitive.Input.Props & {
  /** Its name in a phone's sheet, where the field's own label is not beside it. */
  label?: string | undefined;
}) {
  const sheet = React.useContext(SheetContext);
  const inPopup = React.useContext(InPopup);
  // On a phone the sheet holds the input to find the next chip by, as the field gives it here.
  React.useLayoutEffect(() => {
    if (inPopup || !sheet.sheeted) return;
    const { id: _id, autoFocus: _autoFocus, ...rest } = props;
    sheet.setField({ ...rest, "aria-label": label ?? props["aria-label"] });
  });
  if (inPopup) {
    // The sheet's own copy of the field: the search itself, without the field's id.
    const { id: _id, ...own } = props;
    return (
      <ComboboxPrimitive.Input
        data-slot="combobox-chip-input"
        className={cn("min-h-11 min-w-16 flex-1 text-base outline-none", className)}
        {...own}
        aria-label={label ?? props["aria-label"]}
      />
    );
  }
  if (sheet.sheeted) {
    // On a phone the chips stay in the field and a press here opens the sheet, which holds the
    // input to find the next one by.
    const { id, autoFocus, placeholder, disabled } = props;
    return (
      <ComboboxPrimitive.Trigger
        id={id}
        autoFocus={autoFocus}
        disabled={disabled}
        data-slot="combobox-chip-trigger"
        aria-label={props["aria-label"]}
        aria-invalid={props["aria-invalid"]}
        aria-describedby={props["aria-describedby"]}
        className={cn(
          "min-h-11 min-w-16 flex-1 text-left text-muted-foreground outline-none",
          className,
        )}
      >
        {placeholder ?? "Add"}
      </ComboboxPrimitive.Trigger>
    );
  }
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-chip-input"
      className={cn("min-w-16 flex-1 outline-none", className)}
      {...props}
    />
  );
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor,
};
