import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@ofrecord/ui/components/sheet";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { XIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useBackCloses } from "@/components/form-dialog";

/** Tailwind's `xl`, from which the panel sits beside the stack in the rail's place. */
const WIDE = "(width >= 80rem)";

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** Whether the window is 1280 px wide or more, as the stylesheet's `xl` reads it. */
export const useWide = () =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

/**
 * The process editor's side panel (docs/client-architecture.md, The process editor; Layers, not
 * reveals): the open card's fields, drawn into `setSlot`'s element by `OpenCard`, while the stack
 * stays as it was, its row marked as the one open, as Klaviyo's and Unify's flow builders open a
 * step beside the flow. From 1280 px it heads the rail's column beside the stack, above the
 * report and What changes, the column scrolling on its own; narrower, a sheet from the right, the
 * whole screen on a phone, which Back closes. Escape and its close control close it, with focus back on the card's row.
 */
export function CardPanel({
  open,
  title,
  wide,
  onClose,
  setSlot,
  initialFocus,
}: {
  open: boolean;
  /** What is open: Step, Stage, Milestone, Intake, Process settings, or Check. */
  title: string;
  wide: boolean;
  onClose: () => void;
  setSlot: (slot: HTMLElement | null) => void;
  /** The open card's first field, which takes focus as the sheet opens. */
  initialFocus: () => HTMLElement | null;
}) {
  const phone = useIsMobile();
  useBackCloses(open && !wide, onClose);
  if (wide)
    return open ? (
      <section
        aria-label={title}
        className="flex shrink-0 flex-col gap-3 rounded-lg border bg-card p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium">{title}</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Close ${title.toLowerCase()}`}
            onClick={onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
        <div ref={setSlot} className="flex flex-col gap-4" />
      </section>
    ) : null;
  // A card nested in the open one (a step's check) takes its own Escape first.
  const change = (next: boolean, details: { event?: Event | undefined }) => {
    if (!next && !details.event?.defaultPrevented) onClose();
  };
  const close = (
    <Button variant="ghost" size="icon-sm" touch aria-label={`Close ${title.toLowerCase()}`} />
  );
  const body = (
    <div
      ref={setSlot}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4 pb-6"
    />
  );
  const focus = {
    // What the specs find the panel by, as a sheet or as a phone's screen.
    "data-card-panel": "",
    initialFocus: () => initialFocus() ?? true,
    // The editor puts focus back on the card's row as it closes.
    finalFocus: false as const,
  };
  // On a phone the whole visible screen, above the keyboard, as a form's sheet is
  // (`fullOnPhone`); between 768 and 1280 px a sheet from the right.
  if (phone)
    return (
      <Dialog open={open} onOpenChange={change}>
        <DialogContent
          fullOnPhone
          showCloseButton={false}
          className="flex flex-col gap-0 overflow-hidden p-0"
          {...focus}
        >
          <DialogHeader className="shrink-0 flex-row items-center justify-between gap-2 border-b p-4">
            <DialogTitle>{title}</DialogTitle>
            <DialogClose render={close}>
              <XIcon aria-hidden />
            </DialogClose>
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    );
  return (
    <Sheet open={open} onOpenChange={change}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-full gap-0 overflow-hidden data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        {...focus}
      >
        {/* Held at the top while a long card scrolls under it, its close control with it. */}
        <SheetHeader className="shrink-0 flex-row items-center justify-between gap-2 border-b">
          <SheetTitle>{title}</SheetTitle>
          <SheetClose render={close}>
            <XIcon aria-hidden />
          </SheetClose>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}
