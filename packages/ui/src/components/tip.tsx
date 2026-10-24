import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ofrecord/ui/components/tooltip";
import type { ReactElement } from "react";

/**
 * A control's name, and its key when it has one, shown while the pointer rests on it or it has
 * focus. The control keeps its own accessible name; `keys`, the key as `aria-keyshortcuts` names
 * it, goes on the control with the key shown, so the two never differ.
 */
export function Tip({
  label,
  shortcut,
  keys,
  children,
}: {
  label: string;
  shortcut?: string | undefined;
  keys?: string | undefined;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} {...(keys ? { "aria-keyshortcuts": keys } : {})} />
      <TooltipContent side="bottom">
        {label}
        {shortcut && <Kbd>{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}
