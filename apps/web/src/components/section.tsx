import { type ReactNode, useId } from "react";

/** A titled part of a page or panel, with the one section heading style. */
export function Section({
  title,
  level = 2,
  className,
  children,
}: {
  title: string;
  level?: 2 | 3;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={id} className={className ?? "flex flex-col gap-2"}>
      <Heading id={id} className="text-xs font-medium text-muted-foreground">
        {title}
      </Heading>
      {children}
    </section>
  );
}
