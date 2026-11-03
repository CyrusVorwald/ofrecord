import { Tip } from "@ofrecord/ui/components/tip";
import type { ReactElement } from "react";
import { type ActionKey, useKeyShown } from "@/lib/actions";

/**
 * How long a tip waits under the pointer before it opens, Linear's measured 450 ms; once one is
 * open, the next control's opens at once (the one `TooltipProvider`, in `__root.tsx`).
 */
export const TIP_DELAY_MS = 450;

/**
 * A control's name and its key from the one binding: shown in the tip and named on the control
 * (`aria-keyshortcuts`) together, and neither while single keys are off and it is one (KB-6, KB-7).
 */
export function KeyTip({
  label,
  bound,
  children,
}: {
  label: string;
  bound: ActionKey;
  children: ReactElement;
}) {
  const shown = useKeyShown(bound);
  return (
    <Tip label={label} shortcut={shown?.display} keys={shown?.aria}>
      {children}
    </Tip>
  );
}
