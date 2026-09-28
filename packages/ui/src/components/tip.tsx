import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import type { ReactElement } from "react";

/**
 * A control's name, and its key when it has one, shown while the pointer rests on it or it has
 * focus. The control keeps its own accessible name.
 */
export function Tip({
  label,
  shortcut,
  children,
}: {
  label: string;
  shortcut?: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
