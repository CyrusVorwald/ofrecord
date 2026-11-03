import type { BlockChange } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";

const changeWords = { added: "Added", removed: "Removed", changed: "Changed" } as const;

/**
 * What a revision or a suggestion changed, block by block and word by word, as GitHub's and
 * Linear's history draw it: words taken out struck through, words put in marked, a screen reader
 * told which is which.
 */
export function PageChanges({ changes }: { changes: readonly BlockChange[] }) {
  if (changes.length === 0)
    return <p className="text-sm text-muted-foreground">No change to the text.</p>;
  return (
    <ol className="flex flex-col gap-2 text-sm">
      {changes.map((c) => (
        <li key={`${c.block_id}-${c.change}`} className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{changeWords[c.change]}</span>
          <p className="wrap-anywhere whitespace-pre-wrap">
            {c.segments.map((s, i) =>
              s.op === "equal" ? (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: a change's parts in their order, drawn from its text alone
                  key={i}
                >
                  {s.text}
                </span>
              ) : (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: a change's parts in their order, drawn from its text alone
                  key={i}
                  className={cn(
                    "rounded-xs",
                    s.op === "insert" ? "bg-success/15" : "bg-destructive/10 line-through",
                  )}
                >
                  <span className="sr-only">{s.op === "insert" ? "Added: " : "Removed: "}</span>
                  {s.text}
                </span>
              ),
            )}
          </p>
        </li>
      ))}
    </ol>
  );
}
