import { CollapsibleTrigger } from "@ofrecord/ui/components/collapsible";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

/** A collapsible's trigger: its name, quiet, and a chevron that turns as it opens. */
export function DisclosureTrigger({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <CollapsibleTrigger
      title={title}
      className="group flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
    >
      {children}
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 transition-transform group-data-panel-open:rotate-90"
      />
    </CollapsibleTrigger>
  );
}
