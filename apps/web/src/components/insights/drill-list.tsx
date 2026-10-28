import type { QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { Link } from "@tanstack/react-router";
import { formatHours } from "@/lib/format";
import { drillOf, type Insight, type Mark, pointsOf } from "@/lib/insights";

/** How many rows a drill lists in the pane; the list it opens holds them all. */
const SHOWN = 50;

/**
 * The rows behind a mark (docs/client-architecture.md, Insights), as Linear lists a drilled bar's
 * issues under its chart: each row's case, its requirement, and its hours for a duration. Shown for
 * a measure of decisions or requirements, a mark with no condition, and in fullscreen, where the
 * list is hidden; there "Show in the list" narrows the list as a bar does and leaves fullscreen
 * (review S4), and for decisions and requirements opens their list.
 */
export function DrillList({
  insight,
  mark,
  projectSlug,
  onOpenList,
  onClear,
}: {
  insight: Insight;
  projectSlug: string;
  mark: Mark;
  onOpenList: (subject: Insight["subject"], drill: QueryFilter) => void;
  onClear: () => void;
}) {
  const points = pointsOf(insight, mark);
  const drill = drillOf(insight, mark);
  const group = insight.groups.find((g) => g.key === mark.group)?.name ?? mark.group;
  const segment = insight.segments.find((s) => s.key === mark.segment)?.name;
  const noun = { cases: "cases", requirements: "requirements", decisions: "decisions" }[
    insight.subject
  ];
  return (
    <section aria-labelledby="drill-title" className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="drill-title" className="flex-1 text-xs font-medium">
          {[group, segment].filter(Boolean).join(" · ")}: {points.length}{" "}
          {points.length === 1 ? noun.slice(0, -1) : noun}
        </h3>
        {drill && (
          <Button
            variant="outline"
            size="sm"
            touch
            onClick={() => onOpenList(insight.subject, drill)}
          >
            {
              {
                cases: "Show in the list",
                decisions: "Open in decisions",
                requirements: "Open in requirements",
              }[insight.subject]
            }
          </Button>
        )}
        <Button variant="ghost" size="sm" touch onClick={onClear}>
          Clear
        </Button>
      </div>
      <ul className="flex flex-col">
        {points.slice(0, SHOWN).map((p) => (
          <li key={p.id}>
            <Link
              to="/projects/$projectSlug/cases/$caseId"
              params={{ projectSlug, caseId: p.case_id }}
              className="flex min-h-8 items-center gap-2 rounded-sm px-1 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-11"
            >
              <span className="text-muted-foreground tabular-nums">Case {p.case_number}</span>
              <span className="flex-1 truncate">{p.case_title}</span>
              {p.value !== null && <span className="tabular-nums">{formatHours(p.value)}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {points.length > SHOWN && (
        <p className="text-xs text-muted-foreground">
          {points.length - SHOWN} more{drill ? "; show them in the list" : ""}.
        </p>
      )}
    </section>
  );
}
