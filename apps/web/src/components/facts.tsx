import type { ReactNode } from "react";

export type Fact = [label: string, value: ReactNode];

/**
 * Labelled values, label over value in a grid of two columns, four under an `@container` ancestor
 * of 3xl width or more, so the same fields align from row to row; `inline`, each on one line
 * beside the next.
 */
export function Facts({ facts, inline = false }: { facts: Fact[]; inline?: boolean }) {
  if (!facts.length) return null;
  return (
    <dl
      className={
        inline
          ? "flex flex-wrap gap-x-4 gap-y-1 text-sm"
          : "grid grid-cols-2 gap-x-6 gap-y-3 text-sm @3xl:grid-cols-4"
      }
    >
      {facts.map(([label, value], i) => (
        <div
          key={i}
          className={
            inline ? "flex min-w-0 items-baseline gap-1.5" : "flex min-w-0 flex-col gap-0.5"
          }
        >
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
