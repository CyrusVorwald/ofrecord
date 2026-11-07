import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useAtOpen, useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "cn";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";

/** What a phone's menu sheet holds for its popup: its history entry's hold on a pressed item. */
const SheetContext = React.createContext<ReturnType<typeof useLayerEntry> | null>(null);

/**
 * Below 768 px a menu is a bottom sheet with a history entry of its own (CT-7): Back closes it, and
 * an item acts once the entry is gone (`useLayerEntry`).
 */
function DropdownMenu({ open, onOpenChange, actionsRef, ...props }: MenuPrimitive.Root.Props) {
  const phone = useIsMobile();
  const [shown, setShown] = React.useState(false);
  const own = React.useRef<MenuPrimitive.Root.Actions | null>(null);
  const actions = actionsRef ?? own;
  // Whether it is a sheet with an entry is decided as it opens, so a turned phone keeps it.
  const sheeted = useAtOpen(open ?? shown, phone);
  const sheet = useLayerEntry(sheeted && (open ?? shown), () => actions.current?.close());
  return (
    <SheetContext.Provider value={sheeted ? sheet : null}>
      <MenuPrimitive.Root
        data-slot="dropdown-menu"
        {...(open === undefined ? {} : { open })}
        actionsRef={actions}
        onOpenChange={(next, details) => {
          setShown(next);
          onOpenChange?.(next, details);
        }}
        {...props}
      />
    </SheetContext.Provider>
  );
}

function DropdownMenuPortal({ ...props }: MenuPrimitive.Portal.Props) {
  return <MenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({ ...props }: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  ...props
}: MenuPrimitive.Popup.Props &
  Pick<MenuPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  const sheet = React.useContext(SheetContext);
  return (
    <MenuPrimitive.Portal>
      {/*
        Below 768 px a menu is a bottom sheet over the page, as a dialog is (CT-7): it slides up
        from the screen's foot, never taller than leaves a strip of the backdrop to tap above it.
      */}
      <MenuPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay md:hidden" />
      <MenuPrimitive.Positioner
        className="isolate z-50 outline-none max-md:fixed! max-md:inset-x-0! max-md:top-auto! max-md:bottom-0! max-md:transform-none!"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          className={cn(
            "z-50 max-h-(--available-height) w-(--anchor-width) min-w-32 max-md:max-h-[85dvh] max-md:w-full max-md:rounded-b-none max-md:p-2 max-md:pb-safe max-md:has-[[data-slot=dropdown-menu-sub-trigger][data-popup-open]]:invisible origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95 max-md:duration-250 max-md:data-open:fade-in-100 max-md:data-open:zoom-in-100 max-md:data-open:slide-in-from-bottom max-md:data-closed:fade-out-100 max-md:data-closed:zoom-out-100 max-md:data-closed:slide-out-to-bottom",
            className,
          )}
          {...(sheet ? { onClickCapture: sheet.onClickCapture } : {})}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: MenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.GroupLabel
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(
        "px-1.5 py-1 text-xs font-medium text-muted-foreground data-inset:pl-7",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: MenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      // An item that keeps the menu open (a write that says "Exporting…" on itself) acts in place
      // on a phone's sheet, not once the sheet's entry is popped (`useLayerEntry`).
      data-keeps-open={props.closeOnClick === false || undefined}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 px-1.5 py-1 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

/** Closes the submenu it is in: a phone's Back row, as its sheet takes the menu's place. */
const SubmenuClose = React.createContext<(() => void) | null>(null);

function DropdownMenuSub({ open, onOpenChange, ...props }: MenuPrimitive.SubmenuRoot.Props) {
  const [shown, setShown] = React.useState(false);
  const isOpen = open ?? shown;
  return (
    <SubmenuClose.Provider value={() => setShown(false)}>
      <MenuPrimitive.SubmenuRoot
        data-slot="dropdown-menu-sub"
        open={isOpen}
        onOpenChange={(next, details) => {
          setShown(next);
          onOpenChange?.(next, details);
        }}
        {...props}
      />
    </SubmenuClose.Provider>
  );
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 px-1.5 py-1 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7 data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -3,
  side = "right",
  sideOffset = 0,
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuContent>) {
  const back = React.useContext(SubmenuClose);
  return (
    <DropdownMenuContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "w-auto min-w-[96px] rounded-xl bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    >
      {/* On a phone the submenu's sheet takes the menu's place, and this row goes back to it. */}
      {back && (
        <button
          type="button"
          data-slot="dropdown-menu-sub-back"
          onClick={back}
          className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-1.5 text-sm max-md:text-base text-muted-foreground outline-hidden focus-visible:bg-accent md:hidden"
        >
          <ChevronLeftIcon aria-hidden />
          Back
        </button>
      )}
      {children}
    </DropdownMenuContent>
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 py-1 pr-8 pl-1.5 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({ ...props }: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: MenuPrimitive.RadioItem.Props & {
  inset?: boolean;
}) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 py-1 pr-8 pl-1.5 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

function DropdownMenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
