import type { CaseListItem } from "@ofrecord/schemas";
import type { caseGroups } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useNavigate } from "@tanstack/react-router";
import { Fragment } from "react";
import { ErrorMessage } from "@/components/error-message";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import type { Output } from "@/lib/api";
import { CaseRow } from "./case-row";

type GroupTotals = NonNullable<Output<"list-cases">["group_totals"]>;

const groupKeys = {
  none: () => "",
  process: (row: CaseListItem) => row.process_id,
  final_state: (row: CaseListItem) => row.final_state ?? "active",
};

/**
 * A Project's cases, one row each, grouped as the server grouped them under a heading with the
 * group's name and count; arrow keys or j and k move through every row and Enter opens one. A list
 * read again keeps its rows where they are: `list` names the list, and `pending` says the rows are
 * still the list shown before it.
 */
export function CaseList({
  rows,
  list,
  pending,
  projectSlug,
  group,
  groupTotals,
  more,
}: {
  rows: CaseListItem[];
  list: string;
  pending: boolean;
  projectSlug: string;
  group: (typeof caseGroups)[number];
  groupTotals: GroupTotals | null;
  more?: More | undefined;
}) {
  const navigate = useNavigate();
  const groupOf = groupKeys[group];
  const shown = useSteadyOrder(rows, list, {
    groupOf: group === "none" ? undefined : groupOf,
    pending,
  });
  const { itemProps, focusFirstLoaded } = useListNavigation(
    shown.map((row) => row.id),
    (caseId) =>
      void navigate({
        to: "/projects/$projectSlug/cases/$caseId",
        params: { projectSlug, caseId },
      }),
  );
  const showProcess = group !== "process" && new Set(rows.map((row) => row.process_id)).size > 1;
  const sections: { key: string; rows: CaseListItem[] }[] = [];
  for (const row of shown) {
    const key = groupOf(row);
    const last = sections.at(-1);
    if (last?.key === key) last.rows.push(row);
    else sections.push({ key, rows: [row] });
  }

  return (
    <>
      {sections.map((section) => {
        const totals = groupTotals?.find((g) => g.key === section.key);
        return (
          <Fragment key={section.key}>
            {group !== "none" && (
              <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
                {totals?.name}{" "}
                <span className="tabular-nums">{totals?.total ?? section.rows.length}</span>
              </h2>
            )}
            <ul
              aria-label={group === "none" ? "Cases" : totals?.name}
              className="flex flex-col divide-y border-b"
            >
              {section.rows.map((row) => (
                <li key={row.id}>
                  <CaseRow
                    row={row}
                    projectSlug={projectSlug}
                    showProcess={showProcess}
                    {...itemProps(row.id)}
                  />
                </li>
              ))}
            </ul>
          </Fragment>
        );
      })}
      {more && <ShowMore more={more} first={focusFirstLoaded} />}
    </>
  );
}

/** A list's next page: whether it is loading, how to read it, and why the last read failed. */
export type More = { loading: boolean; load: () => void; error: unknown };

/** Reads the next page after `first`; a read that fails says so under the button, which asks again. */
export function ShowMore({ more, first }: { more: More; first: () => void }) {
  const { loading, error } = more;
  return (
    <div className="flex flex-col gap-2 p-3">
      <Button
        variant="ghost"
        onClick={() => {
          first();
          more.load();
        }}
        disabled={loading}
        aria-busy={loading || undefined}
        touch
      >
        {loading ? "Loading" : "Show more"}
      </Button>
      {error ? <ErrorMessage error={error} /> : null}
    </div>
  );
}

export function CaseListSkeleton() {
  return (
    <ul aria-busy="true" className="flex flex-col divide-y border-b">
      {[0, 1, 2, 3, 4].map((n) => (
        <li key={n} className="flex items-center gap-3 px-4 py-2.5 md:py-2">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-72 max-md:hidden" />
          <Skeleton className="h-4 w-8" />
        </li>
      ))}
    </ul>
  );
}

export function CaseListError({ error }: { error: unknown }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-6">
      <h2 className="text-sm font-medium">The cases could not be loaded</h2>
      <ErrorMessage error={error} />
    </div>
  );
}
