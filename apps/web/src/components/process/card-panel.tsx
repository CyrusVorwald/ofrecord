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
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useBackCloses } from "@/components/form-dialog";
import { type Action, bind, useActions } from "@/lib/actions";
import { layerClosed, layerClosing } from "@/lib/toasts";
import { HeldLines } from "./held-lines";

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
  /** Where the open part stands in the stack, from 1, and how many parts there are (Attio's "2 of 8"). */
  at: number;
  of: number;
}

/** What the panel is found by, as an overlay, a sheet, or a phone's screen. */
const PANEL = "data-card-panel";
/** The panel's title, where focus rests when a step leaves none on the header's control. */
const TITLE = "card-panel-title";
/** Where J and K are typed, not pressed: a field, a list, or a picker. */
const TYPING =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="listbox"], [role="menu"]';

/**
 * A step that keeps focus where it was, on the header's control or the panel's title, never in the
 * next part's field (review R2-S2), as Linear's peek and Attio's overlay step: once the control is
 * disabled at the stack's end, or focus was elsewhere, the title takes it.
 */
const keepingFocus = (go: (() => void) | undefined) =>
  go &&
  (() => {
    go();
    requestAnimationFrame(() => {
      const at = document.activeElement;
      const kept =
        at instanceof HTMLElement &&
        at.closest(`[${PANEL}]`) &&
        !at.closest(TYPING) &&
        !(at instanceof HTMLButtonElement && at.disabled);
      if (!kept) document.getElementById(TITLE)?.focus();
    });
  });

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
  // A toast said by a press that closes the sheet (Remove) waits until it has gone (NT-1).
  // Counted once, and given back when the close completes or the panel goes first, so no toast
  // waits on a close that never ends (re-check R2-N3).
  const was = useRef(open);
  const counted = useRef(false);
  const closed = () => {
    if (!counted.current) return;
    counted.current = false;
    layerClosed();
  };
  useLayoutEffect(() => {
    if (was.current && !open && !wide && !counted.current) {
      counted.current = true;
      layerClosing();
    }
    was.current = open;
  }, [open, wide]);
  useEffect(
    () => () => {
      if (counted.current) layerClosed();
    },
    [],
  );
  const previous = useMemo(() => keepingFocus(steps.previous), [steps.previous]);
  const next = useMemo(() => keepingFocus(steps.next), [steps.next]);
  const stepped = { ...steps, previous, next };
  useActions(
    useMemo<Action[]>(
      () =>
        open
          ? [
              ...(previous
                ? [stepAction("panel-previous", "Previous part", PREVIOUS_KEY, previous)]
                : []),
              ...(next ? [stepAction("panel-next", "Next part", NEXT_KEY, next)] : []),
            ]
          : [],
      [open, previous, next],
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
      <StepButtons steps={stepped} />
      {closer}
    </>
  );
  const body = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-4 pb-6">
      {/* The open part's findings (`CardFindings`), held as What changes is. */}
      <div ref={setTop} className="empty:hidden" />
      <HeldLines
        title="What changes"
        lines={changes.map((c) => ({ key: c, text: c, muted: true }))}
        empty="Nothing about it, yet."
        rest="in the rail's What changes"
      />
      <div ref={setSlot} className="flex flex-col gap-4" />
    </div>
  );
  // A sheet and the phone's screen are dialogs, where the page's keys stop, so J and K are heard
  // here, outside a field.
  const stepKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    const go = event.key === "j" ? next : event.key === "k" ? previous : undefined;
    if (!go) return;
    event.preventDefault();
    go();
  };
  const focus = {
    onKeyDown: stepKeys,
    // What the specs find the panel by, as an overlay, a sheet, or a phone's screen.
    "data-card-panel": "",
    initialFocus: () => initialFocus() ?? true,
    // The editor puts focus back on the card's row as it closes.
    finalFocus: false as const,
  };
  // A card nested in the open one (a step's check) takes its own Escape first.
  const change = (shown: boolean, details: { event?: Event | undefined }) => {
    if (!shown && !details.event?.defaultPrevented) onClose();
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
            <h2 id={TITLE} tabIndex={-1} className="truncate font-medium outline-none">
              {title}
            </h2>,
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
              <DialogTitle id={TITLE} tabIndex={-1} className="truncate outline-none">
                {title}
              </DialogTitle>,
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
    <Sheet
      open={open}
      onOpenChange={change}
      onOpenChangeComplete={(opened) => {
        if (!opened) closed();
      }}
    >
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
            <SheetTitle id={TITLE} tabIndex={-1} className="truncate outline-none">
              {title}
            </SheetTitle>,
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

/** Where the part stands, then Previous and Next, each there only while there is a part to go to. */
function StepButtons({ steps }: { steps: PanelSteps }) {
  return (
    <>
      {steps.of > 1 && (
        <span className="shrink-0 px-1 text-xs text-muted-foreground tabular-nums">
          {steps.at} of {steps.of}
        </span>
      )}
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
