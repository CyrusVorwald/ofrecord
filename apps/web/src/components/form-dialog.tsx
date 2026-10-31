import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@ofrecord/ui/components/dialog";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type ComponentProps,
  createContext,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { bind } from "@/lib/actions";
import { useOnline } from "@/lib/online";
import { useStrayGuard } from "@/lib/stray-press";

/** Cmd or Ctrl with Enter sends a layer's form from any of its fields, as Linear's create does. */
export const SUBMIT_KEY = bind("Enter", { mod: true });

const widths = { sm: "sm:max-w-sm", md: "sm:max-w-lg", lg: "sm:max-w-2xl" } as const;

/** Where focus goes as a layer closes: the control that opened it unless told otherwise. */
export type FinalFocus = RefObject<HTMLElement | null> | (() => HTMLElement | null | boolean);

/** The layers a focus return may take focus out of: what still holds focus as one closes. */
const LAYERS = '[role="dialog"], [role="alertdialog"], [data-slot="popover-content"]';

/**
 * Whether focus already sits on a live control outside every layer, as when a create's own write
 * moved it to the new row, or the person has tabbed on since: a late return must not take it back.
 */
const focusMovedOn = () => {
  const at = document.activeElement;
  return (
    at instanceof HTMLElement &&
    at !== document.body &&
    at.id !== "main" &&
    at.isConnected &&
    !at.closest(LAYERS)
  );
};

/**
 * Base UI's `finalFocus` for a layer: by default the control that opened it; a function's element,
 * or, when it finds none (the row it named is gone), the page's content, so focus never falls to
 * the body; `false` leaves focus where the layer's own act put it. Whichever, focus already moved
 * on to a live control outside the layer stays there (review S6).
 */
export const finalFocusOf = (focus: FinalFocus | undefined) => (): HTMLElement | boolean => {
  if (focusMovedOn()) return false;
  if (typeof focus === "function") return focus() ?? document.getElementById("main") ?? true;
  return focus?.current ?? true;
};

/** Tells the dialog its form is sending, so nothing but the answer closes it. */
const Busy = createContext<(busy: boolean) => void>(() => {});

/** The mark on a history entry a dialog pushed as it opened, so Back closes it. */
const LAYER = "ofrecordLayer";

/**
 * Back closes an open dialog (interaction standard CT-4, CT-7): opening pushes a history entry on
 * the same address, Back pops it and closes the dialog, and closing it any other way takes the
 * entry back off.
 *
 * The rule the cleanup rests on: the router's navigations never carry the layer's mark (each push
 * or replace starts from a fresh state), so a current entry that still holds this layer's mark, on
 * the address it was pushed on, is the layer's own entry, and one step back lands on the page it
 * opened from. Unmounted there (a re-read that re-keys its row), it steps back as a close does;
 * once the address moved, it only takes the mark off. So a layer must never be unmounted and
 * navigated away from in the same tick: a navigation sent before the browser has taken the step
 * back could be undone by it. Close it first, or navigate from a layer that stays mounted until the
 * route changes, as the creates that open a page do.
 */
export function useBackCloses(open: boolean, close: () => void) {
  const id = useId();
  const closeRef = useRef(close);
  closeRef.current = close;
  // Set as the dialog unmounts, before the history effect's cleanup reads it (effects clean up in
  // order): an unmount on another address, as when its create navigates away, takes no step back.
  const unmounting = useRef(false);
  useEffect(
    () => () => {
      unmounting.current = true;
    },
    [],
  );
  useEffect(() => {
    if (!open) return;
    window.history.pushState({ ...window.history.state, [LAYER]: id }, "");
    // The address the entry was pushed on: still it at cleanup, the entry is only the layer's.
    const pushedOn = window.location.href;
    // Back pops this dialog's entry: it closes only when its own entry is no longer current.
    const onPop = () => {
      if (window.history.state?.[LAYER] !== id) closeRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (window.history.state?.[LAYER] !== id) return;
      // Unmounted on the address it opened on, as a role's chip is when its change re-reads the
      // list (review R3-S1), the entry is stepped back off like any close; only a layer whose act
      // moved the address keeps it, the mark taken off.
      if (unmounting.current && window.location.href !== pushedOn) {
        const { [LAYER]: _, ...rest } = window.history.state;
        window.history.replaceState(rest, "");
      } else window.history.back();
    };
  }, [open, id]);
}

/**
 * Runs `run` once a layer that `useBackCloses` held has taken its entry back off, at the Back that
 * pops it, or at once where no layer's entry is current (a wider screen), so a layer is never closed
 * and navigated away from, or followed by another layer's entry, in one tick (records-lists
 * re-check R2-N4).
 */
export function afterLayerCloses(run: () => void) {
  // No layer's entry current: nothing will be popped, so it runs as soon as the close has drawn.
  const held = window.history.state?.[LAYER];
  if (!held) {
    window.setTimeout(run, 0);
    return;
  }
  // The layer's own entry gone; another layer's under it may stay.
  const go = () => {
    if (window.history.state?.[LAYER] === held) return;
    window.removeEventListener("popstate", go);
    run();
  };
  window.addEventListener("popstate", go);
}

/** Where focus goes back to: `finalFocus`'s element, else the opener while it is shown, else the page. */
function backTo(finalFocus: FinalFocus | undefined, opener: Element | null): HTMLElement | null {
  const named = typeof finalFocus === "function" ? finalFocus() : finalFocus?.current;
  if (named === false) return null;
  if (named instanceof HTMLElement) return named;
  if (opener instanceof HTMLElement && opener.isConnected) return opener;
  return document.getElementById("main");
}

/**
 * Focus back where it came from when a kept dialog closes by its own act (a save that closes it),
 * as Base UI does when it closes by Escape: to `finalFocus`, else to what had focus as it opened,
 * else to the page's content, never left in the hidden popup or on the body.
 */
function useFocusBack(
  open: boolean,
  popup: RefObject<HTMLElement | null>,
  finalFocus: FinalFocus | undefined,
) {
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (open) {
      opener.current = document.activeElement;
      return;
    }
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at !== document.body && !popup.current?.contains(at)) return;
      backTo(finalFocus, opener.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, popup, finalFocus]);
}

/**
 * A create or an act of several fields in a layer over the page (docs/client-architecture.md,
 * Layers, not reveals; interaction standard CT-3, CT-4 and CT-7), so nothing under it moves:
 * centred an eighth of the way down from 768 px; below it the whole visible screen, above the
 * keyboard, with a history entry so Back closes it. What is typed is kept while it is closed by
 * Escape, a press outside or Back, until it is sent or Cancel discards it. Focus goes to the first
 * field, Escape closes this layer alone, and focus returns to the control that opened it, or to
 * `finalFocus` (the menu's trigger for a layer opened from a menu item, which is gone). While its
 * form is sending, nothing but the answer closes it, and a stray click from the press that opened
 * it is dropped (`useStrayGuard`). `trigger`, the page's control that opens it, renders where the
 * dialog is placed and says it is open (`aria-expanded`), never moving. A layer whose open state
 * is the address's (`history="address"`, the case's `act`) takes no history entry of its own: the
 * navigation that opened it pushed the one Back pops.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  size = "md",
  finalFocus,
  initialFocus,
  trigger,
  history = "own",
  onOpenChangeComplete,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Once it has finished opening or closing, its animation done. */
  onOpenChangeComplete?: ((open: boolean) => void) | undefined;
  /** Whose history entry Back pops to close it: its own, or the address's that opened it. */
  history?: "own" | "address";
  /** The control that opens it, a button; absent when a menu item or a key opens it. */
  trigger?: ReactElement | false | undefined;
  title: string;
  description?: ReactNode;
  size?: keyof typeof widths;
  finalFocus?: FinalFocus | undefined;
  /** The id of the field focused as it opens, where it is not the first control (a tab row). */
  initialFocus?: string | undefined;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const change = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };
  useBackCloses(open && history === "own", () => change(false));
  const stray = useStrayGuard(open);
  const popup = useRef<HTMLDivElement>(null);
  useFocusBack(open, popup, finalFocus);
  return (
    <Dialog
      open={open}
      onOpenChange={change}
      disablePointerDismissal={busy}
      {...(onOpenChangeComplete ? { onOpenChangeComplete } : {})}
    >
      {trigger && <DialogTrigger render={trigger} />}
      <DialogContent
        ref={popup}
        className={widths[size]}
        finalFocus={finalFocusOf(finalFocus)}
        {...(initialFocus
          ? { initialFocus: () => document.getElementById(initialFocus) ?? true }
          : {})}
        keepMounted
        fullOnPhone
        {...stray}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <Busy.Provider value={setBusy}>{children}</Busy.Provider>
      </DialogContent>
    </Dialog>
  );
}

/** What a layer's form sends through: TanStack Form's own submit, and its reset for the draft. */
export interface Submittable {
  handleSubmit: () => unknown;
  /** Clears the draft when Cancel discards it; the form clears it itself once its write lands. */
  reset?: () => void;
}

/**
 * Sends `form` once at a time: a second Cmd or Ctrl with Enter, a held key, or a press while the
 * first send is out does nothing, whatever the render has caught up with. A refusal stays with
 * the write that shows it, and the draft with it; the form clears its draft once its write lands.
 */
function useOneSend(form: Submittable, pending: boolean) {
  const out = useRef(false);
  return async () => {
    if (out.current || pending) return;
    out.current = true;
    try {
      await form.handleSubmit();
    } catch {
      // The write shows its own refusal.
    } finally {
      out.current = false;
    }
  };
}

/** Cmd or Ctrl with Enter sends the form from any field, a long text's included. */
export const onSubmitKey = (event: KeyboardEvent<HTMLFormElement>) => {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.requestSubmit();
};

/**
 * A layer's form: its fields, the refusal no field shows, the offline line, then `footer`, given
 * what the act is described by. It sends once at a time (`useOneSend`), never offline, and keeps
 * its events from the page's forms around it.
 */
export function LayerForm({
  form,
  label,
  pending,
  error,
  className,
  footer,
  children,
}: {
  form: Submittable;
  label: string;
  pending: boolean;
  error?: Error | null | undefined;
  className?: string;
  footer: (describedBy: string | undefined) => ReactNode;
  children: ReactNode;
}) {
  const online = useOnline();
  const offline = useId();
  const send = useOneSend(form, pending);
  return (
    <form
      noValidate
      aria-label={label}
      className={cn("flex min-w-0 flex-col", className)}
      onKeyDown={onSubmitKey}
      onSubmit={(event) => {
        // A layer's form is portalled, but React bubbles its events through the page's tree:
        // a form the layer sits inside must not send too.
        event.preventDefault();
        event.stopPropagation();
        if (online) void send();
      }}
    >
      {children}
      {error && <ErrorMessage error={error} />}
      {!online && (
        <p id={offline} className="text-sm text-muted-foreground">
          {OFFLINE_REASON}
        </p>
      )}
      {footer(online ? undefined : offline)}
    </form>
  );
}

/**
 * The form of a `FormDialog`: its fields (TanStack Form's, as every form of more than one field
 * holds its state), the refusal no field shows, then the footer, `secondary` and Cancel, then the
 * act, which names what it does. The server's contract is the one check: nothing is refused here
 * before it is sent, and the act is disabled only while sending or offline (IN-4, IN-5). One send
 * at a time: Enter, Cmd or Ctrl with Enter, and the act do nothing while one is out, and Cancel
 * waits for its answer. Cancel discards what was typed; Escape keeps it.
 */
export function DialogForm({
  form,
  label,
  act,
  pending,
  error,
  destructive = false,
  secondary,
  actProps,
  className,
  children,
}: {
  form: Submittable;
  label: string;
  act: string;
  pending: boolean;
  /** The refusal no field shows (`useProblems`'s `unshown`). */
  error?: Error | null | undefined;
  destructive?: boolean;
  /**
   * The act's own handlers and description, as a route command asks for its dry run when the act
   * is focused or pointed at and is described by the confirmation it shows (AnchoredForm's too).
   */
  actProps?: Partial<ComponentProps<typeof CommandButton>> & Record<`data-${string}`, string>;
  /** Another way out beside Cancel, such as Use the default. */
  secondary?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const setBusy = useContext(Busy);
  useEffect(() => {
    setBusy(pending);
    return () => setBusy(false);
  }, [pending, setBusy]);
  return (
    <LayerForm
      form={form}
      label={label}
      pending={pending}
      error={error}
      className={cn("gap-4", className)}
      footer={(describedBy) => (
        <DialogFooter>
          {secondary}
          <DialogClose
            render={<Button type="button" variant="ghost" touch disabled={pending} />}
            onClick={() => form.reset?.()}
          >
            Cancel
          </DialogClose>
          <CommandButton
            type="submit"
            touch
            variant={destructive ? "destructive" : "default"}
            pending={pending}
            aria-keyshortcuts={SUBMIT_KEY.aria}
            title={`${act} (${SUBMIT_KEY.display})`}
            {...actProps}
            aria-describedby={
              [describedBy, actProps?.["aria-describedby"]].filter(Boolean).join(" ") || undefined
            }
          >
            {act}
          </CommandButton>
        </DialogFooter>
      )}
    >
      {children}
    </LayerForm>
  );
}
