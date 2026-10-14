import type { ChecklistLine } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  ClockAlertIcon,
  ClockFadingIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useId } from "react";

/**
 * The glyph and colour of a line: met is green; an overdue deadline and a check's concern amber; a
 * check still running a muted clock, as GitHub's merge box marks a check in progress.
 */
function markOf(line: ChecklistLine): { glyph: LucideIcon; className: string; said: string } {
  if (line.met) return { glyph: CircleCheckIcon, className: "text-success", said: "Met" };
  if (line.kind === "deadline")
    return { glyph: ClockAlertIcon, className: "text-warning", said: "Overdue" };
  if (line.running)
    return { glyph: ClockFadingIcon, className: "text-muted-foreground", said: "Running" };
  if (line.kind === "checks")
    return { glyph: TriangleAlertIcon, className: "text-warning", said: "Concern" };
  return { glyph: CircleDashedIcon, className: "text-muted-foreground", said: "Not yet" };
}

/**
 * What must be true before the decision completes the requirement, directly above it, as GitHub's
 * merge box lists its conditions above Merge: one quiet line each, the engine's sentence after a
 * glyph that says whether it holds. Nothing to press; nothing when the requirement has none.
 */
export function DecisionConditions({
  lines,
  summary,
}: {
  lines: ChecklistLine[];
  /** The engine's line above them: "Ready to decide.", or how many to look at. */
  summary?: string | undefined;
}) {
  const id = useId();
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {summary && (
        <p id={id} className="font-medium text-pretty">
          {summary}
        </p>
      )}
      <ul
        aria-label="Before you decide"
        aria-describedby={summary ? id : undefined}
        className="flex flex-col gap-1.5"
      >
        {lines.map((line) => {
          const { glyph: Glyph, className, said } = markOf(line);
          return (
            <li key={`${line.kind}:${line.sentence}`} className="flex items-start gap-2">
              <Glyph aria-hidden className={cn("mt-0.5 size-4 shrink-0", className)} />
              <span className={cn("text-pretty", line.met && "text-muted-foreground")}>
                <span className="sr-only">{said}: </span>
                {line.sentence}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
