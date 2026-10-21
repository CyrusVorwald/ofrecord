import { type ReactNode, useId } from "react";

/** A titled part of a page or panel, with the one section heading style and its `actions` beside it. */
export function Section({
  id: anchor,
  title,
  level = 2,
  actions,
  className,
  children,
}: {
  /** The section's own id, for an address to open it at. */
  id?: string;
  title: ReactNode;
  level?: 2 | 3;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section
      id={anchor}
      aria-labelledby={id}
      className={className ?? "flex scroll-mt-6 flex-col gap-2"}
    >
      <div className="flex items-center justify-between gap-2">
        <Heading id={id} className="text-xs font-medium text-muted-foreground">
          {title}
        </Heading>
        {actions}
      </div>
      {children}
    </section>
  );
}
