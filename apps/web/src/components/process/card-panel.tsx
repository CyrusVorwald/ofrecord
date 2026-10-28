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
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useSyncExternalStore } from "react";
import { useBackCloses } from "@/components/form-dialog";
import { type Action, bind, useActions } from "@/lib/actions";

/** Tailwind's `lg`, from which the panel overlays the editor's right side beside the stack. */
const WIDE = "(width >= 64rem)";

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** Whether the window is 1024 px wide or more, as the stylesheet's `lg` reads it. */
export const useWide = () =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );

/** Moving the panel to the part before or after the open one, in the stack's order. */
export interface PanelSteps {
  previous: (() => void) | undefined;
  next: (() => void) | undefined;
}

const PREVIOUS_KEY = bind("k");
const NEXT_KEY = bind("j");

/**
 * The process editor's side panel (docs/client-architecture.md, The process editor; Layers, not
 * reveals), as Linear's issue peek and Attio's record overlay open an item over the list's right
 * side: its header the part's name, the part before and after it (K and J, as a list's rows go),
 * and Close; under it, scrolling on its own, the part's findings and what saving changes about it,
 * drawn into `setTop`, then its fields, drawn into `setSlot` by `OpenCard`. The stack stays as it
 * was under it, its row marked as the one open. From 1024 px it overlays the editor's right side,
 * full height, with no scrim and no trap, so the stack stays at hand; narrower a sheet from the
 * right, and on a phone the whole visible screen as a form's sheet is, which Back closes. Escape
 * and Close close it, with focus back on the card's row.
 */
export function CardPanel({
  open,
  title,
  wide,
  onClose,
  setSlot,
  setTop,
  changes,
  steps,
  initialFocus,
}: {
  open: boolean;
  /** The open part's name. */
  title: string;
  wide: boolean;
  onClose: () => void;
  setSlot: (slot: HTMLElement | null) => void;
  setTop: (top: HTMLElement | null) => void;
  /** What saving changes about the open part, in the check's sentences. */
  changes: string[];
  steps: PanelSteps;
  /** The open card's first field, which takes focus as a sheet opens. */
  initialFocus: () => HTMLElement | null;
}) {
  const phone = useIsMobile();
  useBackCloses(open && !wide, onClose);
  useActions(
    useMemo<Action[]>(
      () =>
        open
          ? [
              ...(steps.previous
                ? [stepAction("panel-previous", "Previous part", PREVIOUS_KEY, steps.previous)]
                : []),
              ...(steps.next ? [stepAction("panel-next", "Next part", NEXT_KEY, steps.next)] : []),
            ]
          : [],
      [open, steps.previous, steps.next],
    ),
  );
  const closeProps = {
    variant: "ghost",
    size: "icon-sm",
    touch: true,
    "aria-label": `Close ${title}`,
  } as const;
  const close = <Button {...closeProps} />;
  const head = (heading: ReactNode, closer: ReactElement) => (
    <>
      <div className="min-w-0 flex-1">{heading}</div>
      <StepButtons steps={steps} />
      {closer}
    </>
  );
  const body = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4 pb-6">
      <div ref={setTop} className="flex flex-col gap-2 empty:hidden" />
      {/* Not a landmark, as the rail's "What changes" is: this part's lines of it, at a held two
          lines' height, so a line arriving as the name is typed moves no field under it (A20,
          ST-1); the rest are a press away in the rail, all of them read out here. */}
      <div className="flex flex-col gap-1 text-muted-foreground">
        <h3 className="text-xs font-medium">What changes</h3>
        <ul
          aria-label="What changes to this part"
          className="flex h-10 flex-col overflow-hidden text-sm"
        >
          {changes.length === 0 && <li className="truncate">Nothing about it, yet.</li>}
          {changes.slice(0, changes.length > 2 ? 1 : 2).map((c) => (
            <li key={c} className="truncate" title={c}>
              {c}
            </li>
          ))}
          {changes.length > 2 && (
            <li className="truncate">
              <span className="sr-only">{changes.slice(1).join(" ")}</span>
              <span aria-hidden>And {changes.length - 1} more, in the rail's What changes.</span>
            </li>
          )}
        </ul>
      </div>
      <div ref={setSlot} className="flex flex-col gap-4" />
    </div>
  );
  const focus = {
    // What the specs find the panel by, as an overlay, a sheet, or a phone's screen.
    "data-card-panel": "",
    initialFocus: () => initialFocus() ?? true,
    // The editor puts focus back on the card's row as it closes.
    finalFocus: false as const,
  };
  // A card nested in the open one (a step's check) takes its own Escape first.
  const change = (next: boolean, details: { event?: Event | undefined }) => {
    if (!next && !details.event?.defaultPrevented) onClose();
  };
  if (wide)
    return open ? (
      <section
        // Not the part's name alone: a stage's own section in the stack is named by it too.
        aria-label={`Editing ${title}`}
        data-card-panel=""
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          onClose();
        }}
        className="absolute inset-y-0 right-0 z-20 flex w-112 max-w-full flex-col border-l bg-background shadow-lg"
      >
        <div className="flex shrink-0 items-center gap-1 border-b px-4 py-2">
          {head(
            <h2 className="truncate font-medium">{title}</h2>,
            <Button {...closeProps} onClick={onClose}>
              <XIcon aria-hidden />
            </Button>,
          )}
        </div>
        {body}
      </section>
    ) : null;
  if (phone)
    return (
      <Dialog open={open} onOpenChange={change}>
        <DialogContent
          fullOnPhone
          showCloseButton={false}
          className="flex flex-col gap-0 overflow-hidden p-0"
          {...focus}
        >
          <DialogHeader className="shrink-0 flex-row items-center gap-1 border-b p-4">
            {head(
              <DialogTitle className="truncate">{title}</DialogTitle>,
              <DialogClose render={close}>
                <XIcon aria-hidden />
              </DialogClose>,
            )}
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
        // A light scrim, unblurred, so the stack under it stays legible (Linear's narrow layouts).
        overlayClassName="bg-overlay/50 supports-backdrop-filter:backdrop-blur-none"
        className="w-full gap-0 overflow-hidden data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        {...focus}
      >
        <SheetHeader className="shrink-0 flex-row items-center gap-1 border-b">
          {head(
            <SheetTitle className="truncate">{title}</SheetTitle>,
            <SheetClose render={close}>
              <XIcon aria-hidden />
            </SheetClose>,
          )}
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}

/** Previous and Next, each there only while there is a part to go to. */
function StepButtons({ steps }: { steps: PanelSteps }) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        touch
        aria-label="Previous part"
        title="Previous part (K)"
        aria-keyshortcuts="K"
        disabled={!steps.previous}
        onClick={steps.previous}
      >
        <ChevronUpIcon aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        touch
        aria-label="Next part"
        title="Next part (J)"
        aria-keyshortcuts="J"
        disabled={!steps.next}
        onClick={steps.next}
      >
        <ChevronDownIcon aria-hidden />
      </Button>
    </>
  );
}

/** A key that moves the panel to another part, listed in "?" with the page's keys. */
const stepAction = (id: string, label: string, key: Action["key"], run: () => void): Action => ({
  id,
  label,
  key,
  scope: "page",
  kind: "focus",
  run,
});
