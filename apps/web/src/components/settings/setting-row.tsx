import type { ReactNode } from "react";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { useOfflineReason } from "./settings-layout";

/** A choice that lets something do more than now, asked once first, naming what starts. */
export interface Loosening {
  text: string;
  action: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * One setting as Linear's Workspace page lays one out (wave 7, SA-8): its name and one line of
 * what is in force on the left, its control at the row's end, and anything it opens under it; on a
 * phone the control goes under the line.
 */
export function SettingRow({
  id,
  label,
  line,
  control,
  loosening,
  error,
  children,
}: {
  id: string;
  label: string;
  line: string;
  control?: ReactNode;
  /** Asked in place before a loosening choice is sent (ADR 0003, section 5). */
  loosening?: Loosening | undefined;
  /** The server's refusal of the row's write, under it. */
  error?: Error | null;
  children?: ReactNode;
}) {
  const offline = useOfflineReason();
  return (
    <div className="flex flex-col gap-2 border-b py-3 last:border-b-0">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-6">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={`${id}-label`} className="text-sm font-medium">
            {label}
          </span>
          <span id={`${id}-line`} className="text-sm text-pretty text-muted-foreground">
            {line}
          </span>
        </div>
        {control && <div className="flex shrink-0 md:w-44 md:justify-end">{control}</div>}
      </div>
      {children}
      {loosening && (
        <InlineConfirm
          text={loosening.text}
          action={loosening.action}
          destructive={false}
          pending={loosening.pending}
          describedBy={offline}
          onConfirm={loosening.onConfirm}
          onCancel={loosening.onCancel}
        />
      )}
      {error && <ErrorMessage error={error} />}
    </div>
  );
}
