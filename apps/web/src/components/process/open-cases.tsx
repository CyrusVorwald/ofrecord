import type { CaseListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { VersionRef } from "@/components/case/case-actions";
import { MigrateForm } from "@/components/case/case-command";
import { CaseRow } from "@/components/cases/case-row";
import { ErrorMessage } from "@/components/error-message";
import type { Result } from "@/lib/command";
import { focusShown, useFocusOn } from "@/lib/focus";
import { cases, type ProcessVersion, type Project } from "@/lib/tables";

const HEADING = "open-cases-heading";
const SHOW_MORE = "open-cases-more";
const openerId = (caseId: string) => `migrate-${caseId}`;

/** An earlier version's open cases, when it has any as the page opens (client-architecture). */
export function OpenCases({
  project,
  processId,
  version,
  current,
}: {
  project: Project;
  processId: string;
  version: ProcessVersion;
  current: VersionRef;
}) {
  const [shown] = useState(version.open_cases > 0);
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    ...cases.infiniteListOptions({
      project_id: project.id,
      process_id: processId,
      process_version_id: version.id,
      final_state: "active",
      limit: 50,
    }),
    enabled: shown,
  });
  const [open, setOpen] = useState<string | null>(null);
  // Cases moved while this page shows, left out before the list is read again.
  const [moved, setMoved] = useState<string[]>([]);
  const [announcement, setAnnouncement] = useState({ count: 0, lines: [] as string[] });
  const focusOn = useFocusOn();
  const rows = data?.pages.flatMap((page) => page.items).filter((r) => !moved.includes(r.id));

  // A case moved elsewhere while its form is open takes the form with it.
  useEffect(() => {
    if (open === null || !rows || rows.some((r) => r.id === open)) return;
    setOpen(null);
    focusOn(HEADING);
  }, [open, rows, focusOn]);

  if (!shown) return null;

  const done = (row: CaseListItem, result: Result) => {
    const next = rows?.[(rows?.indexOf(row) ?? 0) + 1];
    setOpen(null);
    setMoved((ids) => [...ids, row.id]);
    setAnnouncement(({ count }) => ({
      count: count + 1,
      lines: [...result.difference.sentences, ...(result.difference.unattended ?? [])],
    }));
    focusOn(next ? openerId(next.id) : hasNextPage ? SHOW_MORE : HEADING);
  };

  return (
    <section id="open-cases" aria-labelledby={HEADING} className="flex flex-col gap-2">
      <h3 id={HEADING} tabIndex={-1} className="font-medium outline-none">
        Open cases
      </h3>
      {!rows ? (
        error ? (
          <ErrorMessage error={error} />
        ) : (
          <div aria-busy="true" className="flex flex-col gap-2">
            <span className="sr-only">Loading the open cases</span>
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        )
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground">No open cases</p>
      ) : (
        <ul className="-mx-4 flex flex-col divide-y">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-col gap-3 pr-4">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <CaseRow row={row} projectSlug={project.slug} showProcess={false} />
                </div>
                {open !== row.id && (
                  <Button
                    id={openerId(row.id)}
                    variant="outline"
                    size="sm"
                    touch
                    onClick={(event) => {
                      const item = event.currentTarget.closest("li");
                      flushSync(() => setOpen(row.id));
                      focusShown(item?.querySelector<HTMLElement>("fieldset button"));
                    }}
                  >
                    Migrate to version {current.number}
                  </Button>
                )}
              </div>
              {open === row.id && (
                <div className="pb-2.5 pl-4">
                  <MigrateForm
                    row={row}
                    version={current}
                    label={`Migrate Case ${row.number}`}
                    onDone={(result) => done(row, result)}
                    onCancel={() => {
                      setOpen(null);
                      focusOn(openerId(row.id));
                    }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {hasNextPage && (
        <Button
          id={SHOW_MORE}
          variant="outline"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
          aria-busy={isFetchingNextPage || undefined}
          touch
          className="w-fit"
        >
          {isFetchingNextPage ? "Loading" : "Show more"}
        </Button>
      )}
      <div role="status" className="sr-only">
        <div key={announcement.count}>
          {announcement.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      </div>
    </section>
  );
}
