import type { ChecklistLine } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  ClockAlertIcon,
  ClockFadingIcon,
  type LucideIcon,
} from "lucide-react";

/**
 * The glyph and colour of a line: met is green; an overdue deadline and a check's concern amber; a
 * check still running a muted clock, as GitHub's merge box marks a check in progress.
 */
function markOf(line: ChecklistLine): { glyph: LucideIcon; className: string } {
  if (line.met) return { glyph: CircleCheckIcon, className: "text-success" };
  if (line.kind === "deadline") return { glyph: ClockAlertIcon, className: "text-warning" };
  if (line.running) return { glyph: ClockFadingIcon, className: "text-muted-foreground" };
  if (line.kind === "checks") return { glyph: CircleAlertIcon, className: "text-warning" };
  return { glyph: CircleDashedIcon, className: "text-muted-foreground" };
}

/**
 * What must be true before the decision completes the requirement, directly above it, as GitHub's
 * merge box lists its conditions above Merge: one quiet line each, the engine's sentence after a
 * glyph that says whether it holds. Nothing to press; nothing when the requirement has none.
 */
export function DecisionConditions({ lines }: { lines: ChecklistLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Before you decide" className="flex flex-col gap-1.5 text-sm">
      {lines.map((line) => {
        const { glyph: Glyph, className } = markOf(line);
        return (
          <li key={`${line.kind}:${line.sentence}`} className="flex items-start gap-2">
            <Glyph aria-hidden className={cn("mt-0.5 size-4 shrink-0", className)} />
            <span className={cn("text-pretty", line.met && "text-muted-foreground")}>
              <span className="sr-only">{line.met ? "Met: " : "Not yet: "}</span>
              {line.sentence}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
