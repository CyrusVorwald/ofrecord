import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { Dialog, DialogContent, DialogTitle } from "@ofrecord/ui/components/dialog";
import { rankGroups, type Scored } from "@ofrecord/ui/lib/command-score";
import { cn } from "cn";
import { SearchIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useMemo } from "react";

// A command menu in the manner of cmdk, on Base UI's Autocomplete: its field is a combobox whose
// list is always shown in place, the highlight moves by active descendant and stops at either end,
// and Enter presses the item highlighted. cmdk's scoring (lib/command-score.ts) filters and ranks
// the items.

/** An item: its value, the label it is shown and found by, and other words it is found by. */
interface CommandEntry extends Scored {
  value: string;
}

/**
 * A group of items under its heading; `unfiltered` ones were found elsewhere and stay as they are,
 * and a `trailing` one comes last, unless the reader holds the order (`rankGroups`).
 */
interface CommandEntries<Item extends CommandEntry> {
  value: string;
  items: readonly Item[];
  unfiltered?: boolean | undefined;
  trailing?: boolean | undefined;
}

/**
 * The field and its list over `items`, grouped: an item is shown when what is typed matches its
 * label or keywords, the best matches first in each group, and the first item shown is highlighted,
 * at once or once something is typed (`highlight`).
 */
function Command<Item extends CommandEntry>({
  items,
  value,
  onValueChange,
  hold,
  highlight = "always",
  children,
}: {
  items: readonly CommandEntries<Item>[];
  value: string;
  onValueChange: (value: string) => void;
  /** The groups' order the reader moved the highlight in, which holds as more arrives (`rankGroups`). */
  hold?: readonly string[] | undefined;
  /**
   * When the first item shown is highlighted, so Enter takes it: `always`, or only once something
   * is typed (`typed`), for a list whose every item writes, where Enter on it untouched must do
   * nothing.
   */
  highlight?: "always" | "typed";
  children: ReactNode;
}) {
  const filteredItems = useMemo(() => rankGroups(items, value, hold), [items, value, hold]);
  return (
    <AutocompletePrimitive.Root
      inline
      open
      autoHighlight={highlight === "always" ? "always" : true}
      keepHighlight
      loopFocus={false}
      items={items}
      filteredItems={filteredItems}
      value={value}
      onValueChange={onValueChange}
    >
      <div
        data-slot="command"
        className="flex size-full flex-col overflow-hidden bg-popover text-popover-foreground"
      >
        {children}
      </div>
    </AutocompletePrimitive.Root>
  );
}

/**
 * The command menu in a dialog, named by `title`: near the top of the screen, and the whole screen
 * on a phone.
 */
function CommandDialog({
  title,
  children,
  finalFocus,
  ...props
}: Omit<ComponentProps<typeof Dialog>, "children"> & {
  title: string;
  children: ReactNode;
  /** Where focus goes as it closes, as the popup takes it; by default, back where it was. */
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        {...(finalFocus === undefined ? {} : { finalFocus })}
        className="top-1/3 flex translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-lg max-md:inset-0 max-md:h-dvh max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:ring-0"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** The field, with anything `children` adds at the end of its row; a search glyph unless `icon`. */
function CommandInput({
  className,
  children,
  icon,
  ...props
}: AutocompletePrimitive.Input.Props & { children?: ReactNode; icon?: ReactNode }) {
  return (
    <div data-slot="command-input-wrapper" className="flex items-center gap-2 border-b px-3">
      {icon ?? <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
      <AutocompletePrimitive.Input
        data-slot="command-input"
        className={cn(
          "flex h-11 w-full min-w-0 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:text-base",
          className,
        )}
        {...props}
      />
      {children}
    </div>
  );
}

/** The list, of a fixed height so the dialog keeps its size as what matches changes. */
function CommandList({ className, ...props }: AutocompletePrimitive.List.Props) {
  return (
    <AutocompletePrimitive.List
      data-slot="command-list"
      className={cn(
        "h-80 scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-contain p-1 empty:p-0 max-md:h-auto max-md:min-h-0 max-md:flex-1",
        className,
      )}
      {...props}
    />
  );
}

/** Stays in the page as a live region, and says its words when nothing matches. */
/**
 * A group under its heading, with `status` beside the heading and not part of its name; a
 * `quiet` group's heading names it to a screen reader alone, for a list of one group.
 */
function CommandGroup({
  heading,
  status,
  quiet = false,
  className,
  children,
  ...props
}: AutocompletePrimitive.Group.Props & {
  heading: string;
  status?: string | undefined;
  quiet?: boolean;
}) {
  return (
    <AutocompletePrimitive.Group
      data-slot="command-group"
      className={cn("py-1 text-foreground", className)}
      {...props}
    >
      <div
        className={cn(
          "flex items-baseline justify-between gap-2 px-2 py-1.5 text-xs text-muted-foreground",
          quiet && "sr-only",
        )}
      >
        <AutocompletePrimitive.GroupLabel className="font-medium">
          {heading}
        </AutocompletePrimitive.GroupLabel>
        {status && <span aria-hidden>{status}</span>}
      </div>
      {children}
    </AutocompletePrimitive.Group>
  );
}

const CommandCollection = AutocompletePrimitive.Collection;

/** An item; the one highlighted is marked by a bar at its start in `--ring`, at 3:1 or more. */
function CommandItem({ className, ...props }: AutocompletePrimitive.Item.Props) {
  return (
    <AutocompletePrimitive.Item
      data-slot="command-item"
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:before:absolute data-highlighted:before:inset-y-1 data-highlighted:before:left-0 data-highlighted:before:w-0.5 data-highlighted:before:rounded-full data-highlighted:before:bg-ring [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandCollection,
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
};
