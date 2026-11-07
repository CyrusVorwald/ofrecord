import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@ofrecord/ui/components/sheet";
import { useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ComponentProps, type ReactElement, type ReactNode, useRef } from "react";
import { type FinalFocus, useReturnFocus } from "@/lib/layer-focus";
import { useStrayGuard } from "@/lib/stray-press";

/**
 * The shared layers with no form of their own, beside `FormDialog`, `AnchoredForm` and
 * `AnchoredLayer`, and `ConfirmDialog` (docs/client-architecture.md, Layers, not reveals). Only
 * these files import the primitives (`tools/biome/raw-layer-import.grit`), so every layer takes a
 * history entry, returns focus to what opened it, and drops the stray click of the press that
 * opened it, with no caller remembering to (interaction standard CT-7, review S1).
 */

/**
 * A panel that slides over the page from a side: the assistant's conversation, a meeting's
 * transcript, the Insights pane, a process editor's part, where the screen is too narrow to hold
 * it beside the page. Back closes it: by its own history entry, or, for one whose open state is the
 * address (`history="address"`), by the navigation that opened it. A long form's panel (a process
 * editor's part) is, on a phone, the whole visible screen above the keyboard, as a form's sheet is
 * (`fullOnPhone`), and may hold its own controls beside its title (`headerEnd`).
 */
export function SidePanel({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  titleProps,
  headerEnd,
  description,
  titleHidden = false,
  side = "right",
  history = "own",
  fullOnPhone = false,
  finalFocus,
  initialFocus,
  showCloseButton = true,
  className,
  headerClassName,
  overlayClassName,
  children,
  ...popup
}: {
  open: boolean;
  onOpenChange: (open: boolean, details: { event?: Event | undefined }) => void;
  /** Told once it has finished opening or closing, its animation done. */
  onOpenChangeComplete?: ((open: boolean) => void) | undefined;
  title: ReactNode;
  /** The title's own id and focusability, where focus may rest on it. */
  titleProps?: Pick<ComponentProps<typeof SheetTitle>, "id" | "tabIndex" | "className">;
  /** Controls in the header's row after the title, as a part's Previous, Next and Close. */
  headerEnd?: ReactNode;
  description?: ReactNode;
  /** Its title for assistive technology alone, where what it holds names itself. */
  titleHidden?: boolean;
  side?: "right" | "bottom";
  history?: "own" | "address";
  /** Below 768 px, the whole visible screen above the on-screen keyboard (`fullOnPhone`). */
  fullOnPhone?: boolean;
  finalFocus?: FinalFocus | undefined;
  initialFocus?: (() => HTMLElement | boolean | null) | undefined;
  showCloseButton?: boolean;
  className?: string;
  headerClassName?: string;
  /** The scrim's classes, as a light one the page shows through. */
  overlayClassName?: string;
  children: ReactNode;
} & Pick<ComponentProps<typeof SheetContent>, "onKeyDown" | "aria-labelledby"> &
  Record<`data-${string}`, string>) {
  useLayerEntry(open && history === "own", () => onOpenChange(false, {}));
  // The popup's element, so focus that moved into another layer stays there as this one closes.
  const popupRef = useRef<HTMLDivElement | null>(null);
  const back = useReturnFocus(open, finalFocus, popupRef);
  const stray = useStrayGuard(open);
  const phone = useIsMobile();
  const content = {
    ref: popupRef,
    finalFocus: back.finalFocus,
    ...(initialFocus ? { initialFocus: () => initialFocus() ?? true } : {}),
    ...stray,
    ...popup,
  };
  // Named by a heading of its own inside (`aria-labelledby`) with its title hidden, it draws no
  // second heading of the same name for a screen reader to meet (eow-f; the Insights sheet).
  const named = titleHidden && popup["aria-labelledby"] !== undefined;
  const header = named ? null : (
    <SheetHeader
      className={cn(
        titleHidden && "sr-only",
        headerEnd && "flex-row items-center gap-1",
        // Clear of Close: 28 px at 12 from the edge, 44 under a coarse pointer, and 8 more.
        showCloseButton && !headerEnd && "pe-12 pointer-coarse:pe-16",
        headerClassName,
      )}
    >
      <SheetTitle {...titleProps}>{title}</SheetTitle>
      {description && <SheetDescription>{description}</SheetDescription>}
      {headerEnd}
    </SheetHeader>
  );
  const root = {
    open,
    onOpenChange: (next: boolean, details: { event?: Event | undefined }) =>
      onOpenChange(next, details),
    ...(onOpenChangeComplete ? { onOpenChangeComplete } : {}),
  };
  if (fullOnPhone && phone)
    return (
      <Dialog {...root}>
        <DialogContent
          fullOnPhone
          showCloseButton={showCloseButton}
          className={cn("flex flex-col gap-0 overflow-hidden p-0", className)}
          {...content}
        >
          {header}
          {children}
        </DialogContent>
      </Dialog>
    );
  return (
    <Sheet {...root}>
      <SheetContent
        side={side}
        showCloseButton={showCloseButton}
        className={className}
        {...(overlayClassName ? { overlayClassName } : {})}
        {...content}
      >
        {header}
        {children}
      </SheetContent>
    </Sheet>
  );
}

/**
 * A dialog to read or choose from, with no form to send: the list of keys, Away's first load.
 * Back closes it by its history entry; focus returns to what opened it.
 */
export function ReadDialog({
  open,
  onOpenChange,
  title,
  description,
  titleHidden = false,
  finalFocus,
  initialFocus,
  size = "md",
  className,
  showCloseButton = true,
  children,
}: {
  open: boolean;
  /** Answers `false` when it refuses to close, which keeps its history entry for the next Back. */
  onOpenChange: (open: boolean) => unknown;
  title: string;
  description?: ReactNode;
  titleHidden?: boolean;
  finalFocus?: FinalFocus | undefined;
  /** Where focus goes as it opens, as a search field; its first control otherwise. */
  initialFocus?: (() => HTMLElement | boolean | null) | undefined;
  size?: "md" | "lg";
  className?: string;
  showCloseButton?: boolean;
  children: ReactNode;
}) {
  useLayerEntry(open, () => onOpenChange(false));
  // The popup's element, so focus that moved into another layer stays there as this one closes.
  const popupRef = useRef<HTMLDivElement | null>(null);
  const back = useReturnFocus(open, finalFocus, popupRef);
  const stray = useStrayGuard(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(size === "lg" && "sm:max-w-2xl", className)}
        showCloseButton={showCloseButton}
        ref={popupRef}
        finalFocus={back.finalFocus}
        {...(initialFocus ? { initialFocus: () => initialFocus() ?? true } : {})}
        {...stray}
      >
        <DialogHeading title={title} description={description} hidden={titleHidden} />
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** A dialog's title and what it is for, or for assistive technology alone (`hidden`). */
export function DialogHeading({
  title,
  description,
  hidden = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  hidden?: boolean | undefined;
}) {
  return (
    <DialogHeader className={cn(hidden && "sr-only")}>
      <DialogTitle>{title}</DialogTitle>
      {description && <DialogDescription>{description}</DialogDescription>}
    </DialogHeader>
  );
}

/**
 * A list beside the caret that a field's own typing drives (an @-mention, a citation's search):
 * focus never leaves the field, Escape and the next keystroke close it, and it is not a layer Back
 * steps through, as no press opened it.
 */
export function CaretPopover({
  open,
  anchor,
  className,
  children,
  ...popup
}: {
  open: boolean;
  anchor: ComponentProps<typeof PopoverContent>["anchor"];
  className?: string;
  children: ReactNode;
} & Pick<ComponentProps<typeof PopoverContent>, "id" | "role" | "aria-label" | "side" | "align">) {
  return (
    <Popover open={open} modal={false}>
      <PopoverContent
        anchor={anchor}
        initialFocus={false}
        finalFocus={false}
        className={className}
        {...popup}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A word's card beside its control, read only, as a tooltip with more room: what a mark means, where
 * the screen's connection stands. It opens on hover (`hover`) or a press, which a touch screen
 * reaches, and a press outside or Escape closes it. Like a tooltip it is no layer Back steps
 * through, and it stays beside its control on a phone.
 */
export function HoverCard({
  trigger,
  label,
  hover = false,
  className,
  side,
  align,
  children,
}: {
  trigger: ReactElement;
  /** The card's name, as it is a dialog to assistive technology: what it says, in short. */
  label: string;
  hover?: boolean;
  className?: string;
  side?: ComponentProps<typeof PopoverContent>["side"];
  align?: ComponentProps<typeof PopoverContent>["align"];
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger openOnHover={hover} render={trigger} />
      <PopoverContent
        aria-label={label}
        className={className}
        {...(side ? { side } : {})}
        {...(align ? { align } : {})}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
