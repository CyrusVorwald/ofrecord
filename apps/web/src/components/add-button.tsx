import { Button } from "@ofrecord/ui/components/button";
import { PlusIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

// Its own module, not card-stack.tsx: a record's value controls draw it on a page under a case, the
// heaviest route, which needs nothing else of the card stack (quality web-14 re-check).

/** An outline button that adds a card to the draft. */
export const AddButton = ({
  children,
  ...props
}: { children: ReactNode } & ComponentProps<typeof Button>) => (
  <Button variant="outline" size="sm" touch className="self-start" {...props}>
    <PlusIcon aria-hidden />
    {children}
  </Button>
);
