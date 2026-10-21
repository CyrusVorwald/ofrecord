import type { ReactNode } from "react";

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
  children,
}: {
  id: string;
  label: string;
  line: string;
  control?: ReactNode;
  children?: ReactNode;
}) {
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
        {control && <div className="shrink-0 md:w-44">{control}</div>}
      </div>
      {children}
    </div>
  );
}
