import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@ofrecord/ui/components/alert-dialog";
import { Button } from "@ofrecord/ui/components/button";
import { useLayerEntry } from "@ofrecord/ui/hooks/use-layer-entry";
import { type ReactElement, type ReactNode, useEffect, useId, useRef } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { type FinalFocus, useReturnFocus } from "@/lib/layer-focus";
import { onSendKey } from "@/lib/send-keys";
import { useStrayGuard } from "@/lib/stray-press";

/**
 * A write asked first, in an alert dialog over the page (docs/client-architecture.md, Layers, not
 * reveals; interaction standard FB-4), for an act that cannot be undone or whose effect leaves
 * OfRecord: its title, the consequence in a sentence (`text`), an optional Reason, then Cancel,
 * which has focus, and the act, red unless `destructive` is false. The server's refusal, then
 * `errorAction`, shows inside it, under the consequence and above what is asked, and it stays open
 * until the write is done or cancelled; while the act is out, Escape and Cancel wait for its
 * answer. A stray click from the press that opened it is dropped (`useStrayGuard`). Escape
 * cancels; focus returns to the control that opened it (a menu's control, for one a menu's item
 * opened), or to `finalFocus`. A bottom sheet below 768 px; a history entry at every width, so Back
 * cancels it. It replaces confirming in place.
 */
export function ConfirmDialog({
  open,
  title,
  text,
  action,
  destructive = true,
  pending = false,
  error,
  errorAction,
  onConfirm,
  onCancel,
  describedBy,
  disabled = false,
  alternative,
  reason,
  reasonRequired = false,
  finalFocus,
  trigger,
  onOpen,
  cancelLabel = "Cancel",
  children,
}: {
  open: boolean;
  /** The control that asks for the act, a button, which says it is open; absent from a menu. */
  trigger?: ReactElement | false | undefined;
  /** Its trigger was pressed. */
  onOpen?: () => void;
  /** The question, "Archive Purchasing?"; the act's own name with a question mark by default. */
  title?: string;
  /** The consequence, in the registry's or the server's sentence. */
  text: ReactNode;
  action: string;
  destructive?: boolean;
  pending?: boolean;
  error?: Error | null | undefined;
  errorAction?: ReactNode;
  /** The act, sent with the reason typed when there is a Reason field (else ""). */
  onConfirm: (reason: string) => void;
  onCancel: () => void;
  /** What the act's button is described by, such as why it is disabled. */
  describedBy?: string | undefined;
  /** The act cannot be taken yet; `describedBy` says why. */
  disabled?: boolean;
  /** Another way out that stays beside Cancel, such as Reassign beside Send again. */
  alternative?: ReactNode;
  /** A Reason field, kept in the audit log: its label. */
  reason?: string | undefined;
  /** The server requires the reason, which the field says before anything is sent. */
  reasonRequired?: boolean;
  finalFocus?: FinalFocus | undefined;
  /** Cancel's own words where the act's opposite says more, as Don't capture beside Capture. */
  cancelLabel?: string;
  /** What the consequence lists below its sentence, such as the findings that asked first. */
  children?: ReactNode;
}) {
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const stray = useStrayGuard(open);
  // One send at a time, whatever the render has caught up with: a second key or press while the
  // first is out does nothing.
  const sent = useRef(false);
  useEffect(() => {
    if (!pending || !open) sent.current = false;
  }, [pending, open]);
  // The Reason's problem at it until it is typed in; any other refusal said whole, above it.
  const { problems, unshown } = useProblems(
    error ?? null,
    reason ? [["reason", `${id}-reason`]] : [],
  );
  const confirm = () => {
    if (sent.current || pending || disabled) return;
    sent.current = true;
    onConfirm(String(new FormData(form.current ?? undefined).get("reason") ?? "").trim());
  };
  // While the act is out, nothing but its answer closes the question: what was asked for is
  // being done, and its refusal must be seen.
  const cancelUnlessSending = () => {
    if (pending) return false;
    onCancel();
    return true;
  };
  // A history entry at every width, as a FormDialog's, so Back cancels it as Escape does (CT-7,
  // review S1); while its act is out Back finds it again.
  useLayerEntry(open, cancelUnlessSending);
  const back = useReturnFocus(open, finalFocus);
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? onOpen?.() : cancelUnlessSending())}>
      {trigger && <AlertDialogTrigger render={trigger} />}
      <AlertDialogContent
        initialFocus={cancel}
        ref={back.popup}
        finalFocus={back.finalFocus}
        {...stray}
      >
        <form
          ref={form}
          noValidate
          aria-label={action}
          className="contents"
          onKeyDown={onSendKey()}
          onSubmit={(event) => {
            // Portalled, yet React bubbles its events through the page's tree: a form the dialog
            // sits inside must not send too.
            event.preventDefault();
            event.stopPropagation();
            confirm();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{title ?? `${action}?`}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">{text}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* What no field shows, above what is asked, as a layer's form draws it (IN-5). */}
          {unshown && <ErrorMessage error={unshown}>{errorAction}</ErrorMessage>}
          {children}
          {reason && (
            <TextField
              id={`${id}-reason`}
              name="reason"
              label={reason}
              problem={problems.reason}
              aria-required={reasonRequired || undefined}
            />
          )}
          <AlertDialogFooter>
            {alternative}
            <Button
              ref={cancel}
              type="button"
              variant="ghost"
              touch
              disabled={pending}
              onClick={cancelUnlessSending}
            >
              {cancelLabel}
            </Button>
            <CommandButton
              type="submit"
              touch
              variant={destructive ? "destructive" : "default"}
              write={{ isPending: pending }}
              disabled={disabled}
              aria-describedby={describedBy}
            >
              {action}
            </CommandButton>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
