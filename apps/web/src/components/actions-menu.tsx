import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { MoreHorizontalIcon } from "lucide-react";
import { Fragment, useRef } from "react";

/**
 * One item of an `ActionsMenu`. One that `opens` a form or a field keeps focus there as the menu
 * closes, not on its control; a destructive one comes last, after a separator.
 */
export interface MenuAction {
  label: string;
  run: () => void;
  opens?: boolean;
  destructive?: boolean;
}

/**
 * Actions behind one "..." control, named by `label`, each at the touch size on a phone; a
 * `hidden` control keeps its place.
 */
export function ActionsMenu({
  id,
  label,
  actions,
  hidden = false,
  className,
}: {
  id?: string;
  label: string;
  actions: MenuAction[];
  hidden?: boolean;
  className?: string;
}) {
  const opening = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open: boolean) => {
        if (open) opening.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            id={id}
            variant="ghost"
            size="icon-sm"
            touch
            aria-label={label}
            className={cn("max-md:-my-2", hidden && "invisible", className)}
          />
        }
      >
        <MoreHorizontalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44" finalFocus={() => !opening.current}>
        {actions.map((action, index) => (
          <Fragment key={action.label}>
            {action.destructive && index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem
              variant={action.destructive ? "destructive" : "default"}
              className="max-md:min-h-11"
              onClick={() => {
                opening.current = action.opens === true;
                action.run();
              }}
            >
              {action.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
