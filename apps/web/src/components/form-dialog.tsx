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
import { useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  type ComponentProps,
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { type FinalFocus, returnTarget, useReturnFocus } from "@/lib/layer-focus";
import { useOnline } from "@/lib/online";
import { onSendKey, SEND_KEY } from "@/lib/send-keys";
import { useStrayGuard } from "@/lib/stray-press";

/** Its width from 640 px: `xl` is a create's expanded width (New case's Expand, Linear's). */
const widths = {
  sm: "sm:max-w-sm",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-5xl",
} as const;

/** Tells the dialog its form is sending, so nothing but the answer closes it. */
const Busy = createContext<(busy: boolean) => void>(() => {});

/**
 * Focus back where it came from when a kept dialog closes by its own act (a save that closes it),
 * as Base UI does when it closes by Escape: to `finalFocus`, else to what opened it, else to the
 * page's content, never left in the hidden popup or on the body.
 */
function useFocusBack(
  open: boolean,
  popup: RefObject<HTMLElement | null>,
  finalFocus: FinalFocus | undefined,
  opener: RefObject<HTMLElement | null>,
) {
  // Only a close moves focus: a dialog mounted closed (one kept on the page) takes nothing.
  const focus = useRef(finalFocus);
  useLayoutEffect(() => {
    focus.current = finalFocus;
  });
  const was = useRef(open);
  useEffect(() => {
    const closed = was.current && !open;
    was.current = open;
    if (!closed) return;
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at !== document.body && !popup.current?.contains(at)) return;
      returnTarget(focus.current, opener.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, popup, opener]);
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
  selectsInitial = false,
  trigger,
  history = "own",
  onOpenChangeComplete,
  headerAction,
  onKeyDown,
  subject,
  children,
}: {
  /**
   * What the form is about (a case's id): its typing is kept through Escape for that subject
   * alone, and a dialog kept on the page while the subject changes (j to the next case) starts
   * empty for the next (review M1).
   */
  subject?: string | undefined;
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
  /**
   * The text of the `initialFocus` field is selected as it opens, so typing replaces it and an
   * arrow key keeps it, as a rename starting from the name (Save as new view's drafted name).
   */
  selectsInitial?: boolean;
  /** A control beside the title, left of the close button, which places itself (an Expand). */
  headerAction?: ReactNode;
  /** A key anywhere in it, such as the key that expands it while a field is being typed in. */
  onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  // While its form is sending it refuses to close, and Back finds it again (useLayerEntry). The
  // refusal cancels Base UI's change, as its documentation asks, so none of its parts hears a close.
  const change = (next: boolean, details?: { cancel: () => void }) => {
    if (!next && busy) {
      details?.cancel();
      return false;
    }
    onOpenChange(next);
    return true;
  };
  useLayerEntry(open && history === "own", () => change(false));
  const stray = useStrayGuard(open);
  const popup = useRef<HTMLDivElement>(null);
  const back = useReturnFocus(open, finalFocus, popup);
  useFocusBack(open, popup, finalFocus, back.opener);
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
        finalFocus={back.finalFocus}
        {...(initialFocus
          ? {
              initialFocus: () => {
                const field = document.getElementById(initialFocus);
                if (selectsInitial && field instanceof HTMLInputElement) field.select();
                return field ?? true;
              },
            }
          : {})}
        keepMounted
        fullOnPhone
        {...(onKeyDown ? { onKeyDown } : {})}
        {...stray}
      >
        <DialogHeader className={cn(headerAction && "pe-20 pointer-coarse:pe-20")}>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {headerAction}
        <Busy.Provider value={setBusy}>
          <Fragment key={subject}>{children}</Fragment>
        </Busy.Provider>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where a `FormDialog`'s `headerAction` stands, beside Close, which is wider under a coarse pointer.
 */
export const headerActionPlace = "absolute top-2 right-10 pointer-coarse:right-14";

/**
 * A `FormDialog`'s footer for a body that is past its form, such as a bulk act's results with only
 * Done: the same bar as `DialogForm`'s, so nothing moves as the form gives way to it.
 */
export const LayerFooter = DialogFooter;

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

/**
 * The refusal no field shows, at the top of a layer's form, scrolled into view as it arrives: a
 * long form is sent from its foot, and focus stays on the act, so a retry is still one press.
 */
function TopAlert({ error }: { error: Error }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  return (
    <div ref={box}>
      <ErrorMessage error={error} />
    </div>
  );
}

/**
 * A layer's form: the refusal no field shows, at the top, then its fields, the offline line, then
 * `footer`, given what the act is described by. It sends once at a time (`useOneSend`), never offline, and keeps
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
      onKeyDown={onSendKey()}
      onSubmit={(event) => {
        // A layer's form is portalled, but React bubbles its events through the page's tree:
        // a form the layer sits inside must not send too.
        event.preventDefault();
        event.stopPropagation();
        if (online) void send();
      }}
    >
      {error && <TopAlert error={error} />}
      {children}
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
 * The form of a `FormDialog`: the refusal no field shows, at the top, then its fields (TanStack
 * Form's, as every form of more than one field holds its state), then the footer, `secondary` and
 * Cancel, then the act, which names what it does. The server's contract is the one check: nothing is refused here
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
  // Before the browser paints, so the dialog's refusal to close is never a render behind the form:
  // set in a passive effect, an Escape pressed as the answer was drawn was still refused.
  useLayoutEffect(() => {
    setBusy(pending);
    return () => setBusy(false);
  }, [pending, setBusy]);
  return (
    <LayerForm
      form={form}
      label={label}
      pending={pending}
      error={error}
      // On a phone's full-height sheet it fills the screen under the title, its footer at the foot.
      className={cn("gap-4 max-md:flex-1", className)}
      footer={(describedBy) => (
        <DialogFooter className="max-md:mt-auto">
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
            write={{ isPending: pending }}
            aria-keyshortcuts={SEND_KEY.aria}
            title={`${act} (${SEND_KEY.display})`}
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
