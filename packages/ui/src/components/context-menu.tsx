import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { useAtOpen, useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "cn";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";

/** What a phone's menu sheet holds for its popup: its history entry's hold on a pressed item. */
const SheetContext = React.createContext<ReturnType<typeof useLayerEntry> | null>(null);

/**
 * Below 768 px a row's menu, opened by a long press, is a bottom sheet with a history entry of its
 * own, as a dropdown menu's is (CT-7): Back closes it, and an item acts once the entry is gone
 * (`useLayerEntry`).
 */
function ContextMenu({
  open,
  onOpenChange,
  actionsRef,
  ...props
}: ContextMenuPrimitive.Root.Props) {
  const phone = useIsMobile();
  const [shown, setShown] = React.useState(false);
  const own = React.useRef<ContextMenuPrimitive.Root.Actions | null>(null);
  const actions = actionsRef ?? own;
  // Whether it is a sheet with an entry is decided as it opens, so a turned phone keeps it.
  const sheeted = useAtOpen(open ?? shown, phone);
  const sheet = useLayerEntry(sheeted && (open ?? shown), () => actions.current?.close());
  return (
    <SheetContext.Provider value={sheeted ? sheet : null}>
      <ContextMenuPrimitive.Root
        data-slot="context-menu"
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

function ContextMenuPortal({ ...props }: ContextMenuPrimitive.Portal.Props) {
  return <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />;
}

function ContextMenuTrigger({ className, ...props }: ContextMenuPrimitive.Trigger.Props) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("select-none", className)}
      {...props}
    />
  );
}

function ContextMenuContent({
  className,
  align = "start",
  alignOffset = 4,
  side = "right",
  sideOffset = 0,
  ...props
}: ContextMenuPrimitive.Popup.Props &
  Pick<ContextMenuPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">) {
  const sheet = React.useContext(SheetContext);
  return (
    <ContextMenuPrimitive.Portal>
      {/*
        Below 768 px the menu is a bottom sheet over the page, as a dropdown menu is (CT-7): it
        slides up from the screen's foot, never taller than leaves a strip of the backdrop above.
      */}
      <ContextMenuPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay md:hidden" />
      <ContextMenuPrimitive.Positioner
        className="isolate z-50 outline-none max-md:fixed! max-md:inset-x-0! max-md:top-auto! max-md:bottom-0! max-md:transform-none!"
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <ContextMenuPrimitive.Popup
          data-slot="context-menu-content"
          className={cn(
            "z-50 max-h-(--available-height) min-w-36 max-md:max-h-[85dvh] max-md:w-full max-md:rounded-b-none max-md:p-2 max-md:pb-safe max-md:has-[[data-slot=context-menu-sub-trigger][data-popup-open]]:invisible origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 max-md:duration-250 max-md:data-open:fade-in-100 max-md:data-open:zoom-in-100 max-md:data-open:slide-in-from-bottom max-md:data-closed:fade-out-100 max-md:data-closed:zoom-out-100 max-md:data-closed:slide-out-to-bottom",
            className,
          )}
          {...(sheet ? { onClickCapture: sheet.onClickCapture } : {})}
          {...props}
        />
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuGroup({ ...props }: ContextMenuPrimitive.Group.Props) {
  return <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />;
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: ContextMenuPrimitive.GroupLabel.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.GroupLabel
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(
        "px-1.5 py-1 text-xs font-medium text-muted-foreground data-inset:pl-7",
        className,
      )}
      {...props}
    />
  );
}

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: ContextMenuPrimitive.Item.Props & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      // An item that keeps the menu open acts in place on a phone's sheet, not once the sheet's
      // entry is popped (`useLayerEntry`).
      data-keeps-open={props.closeOnClick === false || undefined}
      className={cn(
        "group/context-menu-item relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 px-1.5 py-1 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 focus:*:[svg]:text-accent-foreground data-[variant=destructive]:*:[svg]:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

/** Closes the submenu it is in: a phone's Back row, as its sheet takes the menu's place. */
const SubmenuClose = React.createContext<(() => void) | null>(null);

function ContextMenuSub({ open, onOpenChange, ...props }: ContextMenuPrimitive.SubmenuRoot.Props) {
  const [shown, setShown] = React.useState(false);
  const isOpen = open ?? shown;
  return (
    <SubmenuClose.Provider value={() => setShown(false)}>
      <ContextMenuPrimitive.SubmenuRoot
        data-slot="context-menu-sub"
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

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: ContextMenuPrimitive.SubmenuTrigger.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger
      data-slot="context-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 px-1.5 py-1 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7 data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuContent>) {
  const back = React.useContext(SubmenuClose);
  return (
    <ContextMenuContent
      data-slot="context-menu-sub-content"
      className="shadow-lg"
      side="right"
      {...props}
    >
      {/* On a phone the submenu's sheet takes the menu's place, and this row goes back to it. */}
      {back && (
        <button
          type="button"
          data-slot="context-menu-sub-back"
          onClick={back}
          className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-1.5 text-sm max-md:text-base text-muted-foreground outline-hidden focus-visible:bg-accent md:hidden"
        >
          <ChevronLeftIcon aria-hidden />
          Back
        </button>
      )}
      {children}
    </ContextMenuContent>
  );
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: ContextMenuPrimitive.CheckboxItem.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 py-1 pr-8 pl-1.5 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute right-2">
        <ContextMenuPrimitive.CheckboxItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.CheckboxItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioGroup({ ...props }: ContextMenuPrimitive.RadioGroup.Props) {
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}

function ContextMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: ContextMenuPrimitive.RadioItem.Props & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-1.5 rounded-md pointer-coarse:min-h-11 py-1 pr-8 pl-1.5 text-sm max-md:text-base outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute right-2">
        <ContextMenuPrimitive.RadioItemIndicator>
          <CheckIcon />
        </ContextMenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

function ContextMenuSeparator({ className, ...props }: ContextMenuPrimitive.Separator.Props) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-focus/context-menu-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
};
