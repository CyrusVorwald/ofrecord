import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pending } from "@/components/error-message";
import { textLink } from "@/components/tab-link";
import { formatShortDate } from "@/lib/format";
import { encodeReading } from "@/lib/insights";
import { measureRows, type Window } from "@/lib/measures";
import { processHealth } from "@/lib/tables";
import { Group } from "./definition-view";

/** The anchor the case list's link opens the process page at. */
const DECISIONS_ANCHOR = "decisions";

const span = (w: Window) => `${formatShortDate(w.from)} to ${formatShortDate(w.to)}`;

const cell = "px-2 py-1.5 text-right align-top tabular-nums first:pl-0 last:pr-0";

/**
 * How decisions are going (docs/client-architecture.md, Accuracy and health): the process's measures
 * over the last four weeks, the four before, and the change, in a table of text with no colour,
 * arrow, or chart, then what it counted over. A phone keeps the measure and the last four weeks,
 * and folds the weeks before under each value.
 */
export function DecisionMeasures({
  projectId,
  projectSlug,
  processId,
}: {
  projectId: string;
  projectSlug: string;
  processId: string;
}) {
  const { data, error } = useQuery(processHealth(projectId, processId));
  if (data && data.totals.cases === 0) return null;
  return (
    <div id={DECISIONS_ANCHOR} className="scroll-mt-4">
      <Group level={2} title="How decisions are going">
        {!data ? (
          <Pending error={error} what="how decisions are going" />
        ) : (
          <>
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b">
                  <th scope="col" className={cn(cell, "text-left font-normal")}>
                    Measure
                  </th>
                  <th scope="col" className={cn(cell, "font-normal")}>
                    <span className="block text-foreground">Last 4 weeks</span>
                    {span(data.changed.after)}
                  </th>
                  <th scope="col" className={cn(cell, "font-normal max-md:hidden")}>
                    <span className="block text-foreground">4 weeks before</span>
                    {span(data.changed.before)}
                  </th>
                  <th scope="col" className={cn(cell, "font-normal max-md:hidden")}>
                    Change
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {measureRows(data.changed.after, data.changed.before).map((r) => (
                  <tr key={r.label}>
                    <th scope="row" className={cn(cell, "text-left font-normal text-pretty")}>
                      {r.insight ? (
                        <Link
                          to="/projects/$projectSlug/cases"
                          params={{ projectSlug }}
                          search={{
                            process_id: processId,
                            insights: encodeReading({ measure: r.insight }),
                          }}
                          className={textLink}
                        >
                          {r.label}
                        </Link>
                      ) : (
                        r.label
                      )}
                    </th>
                    <td className={cell}>
                      {r.after}
                      <span className="block text-xs text-muted-foreground md:hidden">
                        4 weeks before: {r.before}
                      </span>
                    </td>
                    <td className={cn(cell, "text-muted-foreground max-md:hidden")}>{r.before}</td>
                    <td className={cn(cell, "max-md:hidden")}>
                      {r.change || <span className="sr-only">Nothing to compare</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-sm text-pretty text-muted-foreground">
              {data.coverage}{" "}
              <Link
                to="/projects/$projectSlug/cases"
                params={{ projectSlug }}
                search={{ process_id: processId }}
                className={textLink}
              >
                Show the cases
              </Link>
            </p>
          </>
        )}
      </Group>
    </div>
  );
}
