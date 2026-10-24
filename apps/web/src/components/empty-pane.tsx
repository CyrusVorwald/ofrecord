import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@ofrecord/ui/components/empty";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A pane with nothing chosen, as Linear's split view draws it: a large faint outline glyph in its
 * centre and one muted line under it saying how many wait, with `children` under it where the pane
 * says more. The Inbox's pane and My work's share it, so the glyph is one size in both.
 */
export function EmptyPane({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <Empty className="gap-4 text-muted-foreground">
      <EmptyHeader className="gap-4">
        <EmptyMedia className="mb-0">
          <Icon aria-hidden className="size-24 stroke-1 opacity-50" />
        </EmptyMedia>
        <EmptyTitle className="font-normal">{title}</EmptyTitle>
        {children && <EmptyDescription>{children}</EmptyDescription>}
      </EmptyHeader>
    </Empty>
  );
}
