import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@ofrecord/ui/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { type ReactElement, type ReactNode, useId } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { onSubmitKey, SUBMIT_KEY, type Submittable, useOneSend } from "@/components/form-dialog";
import { useOnline } from "@/lib/online";
import { useStrayGuard } from "@/lib/stray-press";

/**
 * An act of one or two fields on a thing that is already there, opened beside `trigger`, the
 * control that asks for it (docs/client-architecture.md, Layers, not reveals; interaction standard
 * CT-2), as Linear's pickers and GitHub's review box open: a popover anchored to it from 768 px, a
 * bottom sheet below; the control stays where it is and says it is open (`aria-expanded`). It
 * holds its field or fields, the consequence line the act has (`children` may end with it), the
 * refusal no field shows, then Cancel and the act, sent by Cmd or Ctrl with Enter too, once at a
 * time. Escape closes it alone and focus returns to the control; while its act is out, only the
 * answer closes it. Its state is the caller's form, so crossing 768 px, which swaps the popover for
 * the sheet, keeps what was typed.
 */
export function AnchoredForm({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  form,
  act,
  pending,
  error,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control it opens from: a button, which the layer's trigger renders as. */
  trigger: ReactElement;
  title: string;
  description?: ReactNode;
  form: Submittable;
  act: string;
  pending: boolean;
  error?: Error | null | undefined;
  children: ReactNode;
}) {
  const phone = useIsMobile();
  const online = useOnline();
  const offline = useId();
  const send = useOneSend(form, pending);
  const stray = useStrayGuard(open);
  // While its act is out, nothing but the answer closes it.
  const change = (next: boolean) => {
    if (!next && pending) return;
    onOpenChange(next);
  };
  const body = (
    <form
      noValidate
      aria-label={title}
      className="flex min-w-0 flex-col gap-3"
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
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          touch
          disabled={pending}
          onClick={() => {
            form.reset?.();
            change(false);
          }}
        >
          Cancel
        </Button>
        <CommandButton
          type="submit"
          touch
          pending={pending}
          aria-describedby={online ? undefined : offline}
          aria-keyshortcuts={SUBMIT_KEY.aria}
        >
          {act}
        </CommandButton>
      </div>
    </form>
  );
  if (phone)
    return (
      <Dialog open={open} onOpenChange={change} disablePointerDismissal={pending}>
        <DialogTrigger render={trigger} />
        <DialogContent {...stray}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    );
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align="start" className="w-80" {...stray}>
        <PopoverTitle>{title}</PopoverTitle>
        {description && <PopoverDescription>{description}</PopoverDescription>}
        {body}
      </PopoverContent>
    </Popover>
  );
}
