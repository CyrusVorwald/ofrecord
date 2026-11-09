import { Button } from "@ofrecord/ui/components/button";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { SparklesIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { SidePanel } from "@/components/layers";
import { commandOrAlt, useActions } from "@/lib/actions";
import { type Scope, useAssistantAvailable } from "@/lib/assistant";
import { remembered } from "@/lib/remembered";
import { type Session, useKnownSession } from "@/lib/session";
import { Conversation } from "./conversation";

/**
 * ⌘J opens and closes the assistant, bound to nothing else in the app; Alt J off a Mac, where Ctrl
 * J is the browser's Downloads.
 */
export const TOGGLE = commandOrAlt("j");
const WIDTH = { min: 320, max: 640, initial: 384, step: 16 };
const DESCRIPTION = "It reads only what you can read here, and only you see this conversation.";

/** The pane's width the reader last left it at, kept in this browser for them alone. */
const keptWidth = (who: Session | undefined) => remembered<number>(who, "assistant.width");

/** The width kept, the default without one or with one out of bounds. */
function storedWidth(who: Session | undefined): number {
  const n = Number(keptWidth(who).get());
  return n >= WIDTH.min && n <= WIDTH.max ? n : WIDTH.initial;
}
const clamp = (n: number) => Math.min(WIDTH.max, Math.max(WIDTH.min, Math.round(n)));

/** The case the reader left the assistant open on, kept in this tab for them alone. */
const keptOpen = (who: Session | undefined) =>
  remembered<string>(who, "assistant.open", { tab: true });

/** Whether the reader left the assistant open on this case in this tab; closed without. */
const storedOpen = (who: Session | undefined, on: string | undefined): boolean =>
  !!on && keptOpen(who).get() === on;

/** Keeps in this tab that the assistant is open on `on`, or forgets it. */
function keepOpen(who: Session | undefined, on: string | undefined, open: boolean) {
  if (open && on) keptOpen(who).set(on);
  else if (on && storedOpen(who, on)) keptOpen(who).remove();
}

/**
 * Whether the assistant is open on this page, and the key that toggles it. Kept for the case it is
 * about (`on`) in this tab, so it stays open while the reader moves within the case: its tabs, a
 * requirement, a document, one of its meetings, or one of its pages.
 */
export function useAssistantOpen(offered = true, on?: string) {
  const available = useAssistantAvailable() === true && offered;
  const who = useKnownSession();
  // Held for the case it is about: moving to another case reads that case's (sweep web f-1).
  const [held, setHeld] = useState(() => ({ on, open: storedOpen(who, on) }));
  const open = held.on === on ? held.open : storedOpen(who, on);
  const setOpen = useCallback(
    (next: boolean | ((now: boolean) => boolean)) =>
      setHeld((now) => {
        const was = now.on === on ? now.open : storedOpen(who, on);
        const value = typeof next === "function" ? next(was) : next;
        keepOpen(who, on, value);
        return { on, open: value };
      }),
    [on, who],
  );
  useActions(
    available
      ? [
          {
            id: "assistant",
            label: open ? "Close the assistant" : "Ask the assistant",
            key: TOGGLE,
            scope: "page" as const,
            kind: "focus" as const,
            run: () => setOpen((now) => !now),
          },
        ]
      : [],
  );
  return { open, setOpen, available };
}

/**
 * The page beside the assistant (docs/client/assistant.md, The assistant): from 768 px a pane
 * at the side, resizable by its edge with the pointer or the arrow keys, the page staying live
 * beside it, as Linear's and Claude's side panels sit; on a phone a sheet over the page.
 */
export function WithAssistant({
  scope,
  title,
  open,
  onOpenChange,
  children,
}: {
  scope: Scope;
  /** What the head names: "Case 35", or the party's cases. */
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const medium = !useIsMobile();
  // Opened by the reader, the field takes focus, ready to type (daily walkthrough D-18); a page
  // that comes back with it open leaves focus where the page puts it.
  // Whether it was open as of the last render, which the render that opens it reads. Set in an
  // effect, at a render's cost per open and close, since the field takes focus only from a render
  // React has committed with `opening` true.
  const [before, setBefore] = useState(open);
  const opening = open && !before;
  useEffect(() => {
    setBefore(open);
  }, [open]);
  // One conversation per case or party: moving to another starts its own (sweep web f-1).
  const key = scope.kind === "case" ? scope.case_id : scope.record_id;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      {medium ? (
        open && (
          <Pane title={title} onClose={() => onOpenChange(false)}>
            <Conversation key={key} scope={scope} autoFocus={opening} />
          </Pane>
        )
      ) : (
        // From 768 px the pane is a companion beside the page and stays open as its links move
        // the page, as Linear's and Notion's assistants do. On a phone it is a sheet over the
        // whole screen, with its own history entry so Back closes it (CT-7); a link in the
        // conversation closes it as it navigates, so the place it went is what the person sees
        // (layer history: a navigation from a layer closes it).
        <SidePanel
          open={open}
          onOpenChange={onOpenChange}
          side="right"
          title={`Ask about ${title}`}
          description={DESCRIPTION}
          className="w-full gap-0"
          headerClassName="border-b"
        >
          {open && <Conversation key={key} scope={scope} autoFocus />}
        </SidePanel>
      )}
    </div>
  );
}

/** The pane: its edge to resize it, its head, and the conversation. */
function Pane({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const who = useKnownSession();
  const [width, setWidth] = useState(() => storedWidth(who));
  const keep = (n: number) => {
    const next = clamp(n);
    setWidth(next);
    keptWidth(who).set(next);
  };
  // A drag shows the width at each move and keeps it once, as it ends: storage is written once.
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const startX = event.clientX;
    const from = width;
    let last = from;
    const edge = event.currentTarget;
    edge.setPointerCapture(event.pointerId);
    const move = (e: globalThis.PointerEvent) => {
      last = clamp(from + startX - e.clientX);
      setWidth(last);
    };
    // Capture is lost at the pointer's release and when the browser cancels the drag, as a touch
    // taken for a pan: either lets go (runtime R2-19).
    const end = () => {
      edge.removeEventListener("pointermove", move);
      if (last !== from) keptWidth(who).set(last);
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("lostpointercapture", end, { once: true });
  };
  const nudge = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowLeft: WIDTH.step, ArrowRight: -WIDTH.step }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    keep(width + by);
  };
  return (
    <aside
      aria-label={`Ask about ${title}`}
      className="relative flex min-h-0 shrink-0 flex-col border-l bg-background"
      style={{ width }}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a resizable splitter is a focusable separator (WAI-ARIA window splitter). */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the assistant"
        aria-valuenow={width}
        aria-valuemin={WIDTH.min}
        aria-valuemax={WIDTH.max}
        tabIndex={0}
        onPointerDown={drag}
        onKeyDown={nudge}
        // 8 px to grab under a mouse, 24 px under a finger, centred on the border either way; what
        // shows on hover or focus is its ::before, 8 px at every pointer.
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize touch-none outline-none before:absolute before:inset-y-0 before:left-1/2 before:w-2 before:-translate-x-1/2 hover:before:bg-border focus-visible:before:bg-ring pointer-coarse:-left-3 pointer-coarse:w-6"
      />
      <div className="flex items-start justify-between gap-2 border-b p-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-medium">Ask about {title}</h2>
          <p className="text-sm text-muted-foreground">{DESCRIPTION}</p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close the assistant" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      {children}
    </aside>
  );
}

/** The header's control that opens and closes the pane, where the assistant serves the reader. */
export function AskButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  const available = useAssistantAvailable();
  if (!available) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      touch
      aria-pressed={open}
      aria-keyshortcuts={TOGGLE.aria}
      title={`Ask (${TOGGLE.display})`}
      onClick={onClick}
    >
      <SparklesIcon aria-hidden />
      Ask
    </Button>
  );
}
