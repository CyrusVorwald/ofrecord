import type { CaseListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { NoCases } from "@/components/empty-states";
import { CaseStateBadge } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";

const rowClasses = "flex items-center gap-3 px-4 py-2.5 text-sm md:py-2";

/**
 * A Project's cases, one row each; arrow keys move through them and Enter opens one. The process
 * shows only when the rows hold more than one.
 */
export function CaseList({
  projectSlug,
  rows,
  more,
}: {
  projectSlug: string;
  rows: CaseListItem[];
  more?: { loading: boolean; load: () => void } | undefined;
}) {
  const navigate = useNavigate();
  const oneProcess = new Set(rows.map((row) => row.process_id)).size <= 1;
  const path = (caseId: string) => ({
    to: "/projects/$projectSlug/cases/$caseId" as const,
    params: { projectSlug, caseId },
  });
  const { itemProps } = useListNavigation(rows.length, (index) => {
    const row = rows[index];
    if (row) void navigate(path(row.id));
  });
  const heading = (
    <h1 id="cases-heading" className="sr-only">
      Cases
    </h1>
  );
  if (rows.length === 0) {
    return (
      <div className="flex flex-1 p-6">
        {heading}
        <NoCases />
      </div>
    );
  }
  return (
    <>
      {heading}
      <ul aria-labelledby="cases-heading" className="flex flex-col divide-y border-b">
        {rows.map((row, index) => (
          <li key={row.id}>
            <Link
              {...path(row.id)}
              {...itemProps(index)}
              className={cn(
                rowClasses,
                "outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
              )}
            >
              <span className="w-16 shrink-0 text-muted-foreground tabular-nums">
                Case {row.number}
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
              {!oneProcess && (
                <span className="w-48 shrink-0 truncate text-muted-foreground max-md:hidden">
                  {row.process_name}
                </span>
              )}
              <span className="flex w-20 shrink-0 justify-end">
                <CaseStateBadge state={row.final_state} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {more && (
        <div className="p-3">
          <Button
            variant="ghost"
            onClick={more.load}
            disabled={more.loading}
            aria-busy={more.loading || undefined}
            className="max-md:h-11"
          >
            {more.loading ? "Loading" : "Show more"}
          </Button>
        </div>
      )}
    </>
  );
}

export function CaseListSkeleton() {
  return (
    <ul aria-busy="true" className="flex flex-col divide-y border-b">
      {[0, 1, 2, 3, 4].map((n) => (
        <li key={n} className={rowClasses}>
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-5 w-16 rounded-4xl" />
        </li>
      ))}
    </ul>
  );
}
