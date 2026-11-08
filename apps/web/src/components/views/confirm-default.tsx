import { ConfirmDialog } from "@/components/confirm-dialog";

/** Whom a View's new default changes, and whether the audit log records it (a shared View). */
export interface DefaultFor {
  whom: string;
  shared: boolean;
}

/**
 * The question "Set default for everyone" asks first, naming whom it changes, as Linear's "Save
 * current view display options as default" and "Save current insight…" do: the display panel's
 * and the Insights pane's, so both say it the same way. A `ConfirmDialog` whose act is not red:
 * nothing is lost, and anyone who changed theirs keeps their own. It does not close itself on the
 * act: its caller closes it, at once or once the server agreed, and while `pending` it says
 * "Sending" and shows the server's refusal (`error`) inside it.
 */
export function ConfirmDefault({
  open,
  onOpenChange,
  what,
  chose,
  whom,
  onConfirm,
  pending = false,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "display", "insight". */
  what: string;
  /** What the reader chose that becomes the default: "The order, grouping, columns, and finished cases you chose". */
  chose: string;
  whom: DefaultFor | undefined;
  onConfirm: () => void;
  /** The write is out. */
  pending?: boolean;
  /** The server's refusal of the write. */
  error?: Error | null | undefined;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={`Set this ${what} as the default?`}
      text={
        <>
          {chose} become the view's own for {whom?.whom ?? "everyone who opens it"}. Anyone who
          changed theirs keeps their own.
          {whom?.shared && " The change is recorded in the audit log."}
        </>
      }
      action="Set as default"
      destructive={false}
      pending={pending}
      error={error}
      onConfirm={onConfirm}
      onCancel={() => onOpenChange(false)}
    />
  );
}
