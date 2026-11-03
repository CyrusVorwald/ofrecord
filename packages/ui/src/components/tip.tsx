import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import type { ReactElement } from "react";

/**
 * A control's name, and its key when it has one, shown while the pointer rests on it or it has
 * focus. The control keeps its own accessible name; the key comes as one binding, `display` as the
 * tip shows it and `aria` as `aria-keyshortcuts` names it on the control, so the two never differ.
 */
export function Tip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: { display: string; aria?: string | undefined } | undefined;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={children}
        {...(shortcut?.aria ? { "aria-keyshortcuts": shortcut.aria } : {})}
      />
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut.display}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
