import { cn } from "@ofrecord/ui/lib/utils";
import { type ReactNode, useRef } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { useOfflineReason } from "./settings-layout";

/** A choice that lets something do more than now, asked once first, naming what starts. */
export interface Loosening {
  /** The question: "Turn the assistant on?" */
  question: string;
  text: string;
  action: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * One setting as Linear's Workspace page lays one out (wave 7, SA-8): its name and one line of
 * what is in force on the left, its control at the row's end, and anything it opens under it; on a
 * phone the control goes under the line. With `controlId`, the name is the control's own label, so
 * a click on it reaches the control (review S9). A loosening choice is asked first in a
 * `ConfirmDialog`, focus going back to the row's control as it closes.
 */
export function SettingRow({
  id,
  label,
  line,
  control,
  controlId,
  loosening,
  error,
  lineClassName,
  children,
}: {
  id: string;
  label: string;
  line: string;
  /** The line's own box, as a height it holds while its words change (ST-2). */
  lineClassName?: string | undefined;
  control?: ReactNode;
  /** The id of the form control the row's name labels. */
  controlId?: string | undefined;
  /** Asked first, in a dialog over the page, before a loosening choice is sent (ADR 0003, section 5). */
  loosening?: Loosening | undefined;
  /** The server's refusal of the row's write, under it. */
  error?: Error | null;
  children?: ReactNode;
}) {
  const offline = useOfflineReason();
  // The question keeps its words while it closes, after the choice that asked it has gone.
  const asked = useRef(loosening);
  if (loosening) asked.current = loosening;
  return (
    <div className="flex flex-col gap-2 border-b py-3 last:border-b-0">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          {controlId && control ? (
            <label id={`${id}-label`} htmlFor={controlId} className="text-sm font-medium">
              {label}
            </label>
          ) : (
            <span id={`${id}-label`} className="text-sm font-medium">
              {label}
            </span>
          )}
          <span
            id={`${id}-line`}
            className={cn("text-sm text-pretty text-muted-foreground", lineClassName)}
          >
            {line}
          </span>
        </div>
        {control && <div className="flex shrink-0 md:w-44 md:justify-end">{control}</div>}
      </div>
      {children}
      <ConfirmDialog
        open={loosening !== undefined}
        title={asked.current?.question ?? ""}
        text={asked.current?.text ?? ""}
        action={asked.current?.action ?? "Allow"}
        destructive={false}
        pending={loosening?.pending ?? false}
        describedBy={offline}
        onConfirm={() => loosening?.onConfirm()}
        onCancel={() => loosening?.onCancel()}
      />
      {error && <ErrorMessage error={error} />}
    </div>
  );
}
