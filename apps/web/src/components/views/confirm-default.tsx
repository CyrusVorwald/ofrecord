import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";

/** Whom a View's new default changes, and whether the audit log records it (a shared View). */
export interface DefaultFor {
  whom: string;
  shared: boolean;
}

/**
 * The question "Set default for everyone" asks first, naming whom it changes, as Linear's "Save
 * current view display options as default" and "Save current insight…" do: the display panel's
 * and the Insights pane's, so both say it the same way.
 */
export function ConfirmDefault({
  open,
  onOpenChange,
  what,
  chose,
  whom,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "display", "insight". */
  what: string;
  /** What the reader chose that becomes the default: "The order, grouping, columns, and finished cases you chose". */
  chose: string;
  whom: DefaultFor | undefined;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Set this {what} as the default?</DialogTitle>
          <DialogDescription>
            {chose} become the view's own for {whom?.whom ?? "everyone who opens it"}. Anyone who
            changed theirs keeps their own.
            {whom?.shared && " The change is recorded in the audit log."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" touch />}>Cancel</DialogClose>
          <Button
            touch
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            Set as default
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
