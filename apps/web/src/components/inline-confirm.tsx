import { Button } from "@ofrecord/ui/components/button";
import { type ReactNode, useEffect, useRef } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";

/**
 * A write confirmed in place, destructive unless said otherwise: the confirmation, the act, and
 * Cancel, which has focus, as does Escape; the server's refusal, then `errorAction`, shows under
 * it, scrolled into view while focus stays on the act.
 */
export function InlineConfirm({
  text,
  action,
  destructive = true,
  pending = false,
  error,
  onConfirm,
  onCancel,
  describedBy,
  errorAction,
  cancelId,
  disabled = false,
  alternative,
}: {
  text: string;
  action: string;
  destructive?: boolean;
  pending?: boolean;
  error?: Error | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** What the act's button is described by, such as why it is disabled. */
  describedBy?: string | undefined;
  errorAction?: ReactNode;
  /** Cancel's id, for a confirmation opened from elsewhere to move focus to. */
  cancelId?: string;
  /** The act cannot be taken yet; `describedBy` says why. */
  disabled?: boolean;
  /** Another way out that stays beside Cancel, such as Reassign beside Send again. */
  alternative?: ReactNode;
}) {
  const group = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (error) group.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  return (
    <fieldset
      ref={group}
      aria-label={action}
      className="flex min-w-0 flex-col gap-2 text-sm"
      onKeyDown={(event) => {
        // Taken here, so a card or form around the confirmation stays open.
        if (event.key !== "Escape") return;
        event.preventDefault();
        onCancel();
      }}
    >
      <p>{text}</p>
      <div className="flex flex-wrap items-center gap-2">
        <CommandButton
          variant={destructive ? "destructive" : "default"}
          size="sm"
          pending={pending}
          disabled={disabled}
          onClick={onConfirm}
          aria-describedby={describedBy}
          touch
        >
          {action}
        </CommandButton>
        <Button id={cancelId} variant="ghost" size="sm" autoFocus onClick={onCancel} touch>
          Cancel
        </Button>
        {alternative}
      </div>
      {error && <ErrorMessage error={error}>{errorAction}</ErrorMessage>}
    </fieldset>
  );
}
