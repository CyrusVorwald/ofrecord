import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import type { ReactNode } from "react";

/**
 * A settings create of several fields in a dialog over the page, as Linear's, Slack's and Attio's
 * open theirs, so the list behind never moves: its title, an optional line, and the form, rendered
 * only while open; Escape, the close control, or a press outside closes it, focus returning to what
 * opened it. Place hold's dialog is the same.
 */
export function FormDialog({
  open,
  title,
  description,
  wide = false,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  /** Room for a form with rows of fields, as the app's description is. */
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className={`max-h-svh overflow-y-auto ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {open && children}
      </DialogContent>
    </Dialog>
  );
}
