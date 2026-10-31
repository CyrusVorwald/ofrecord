import type { CaseListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { VersionRef } from "@/components/case/case-actions";
import { MigrateForm } from "@/components/case/case-command";
import { CaseRow } from "@/components/cases/case-row";
import { Pending } from "@/components/error-message";
import { ShowMore } from "@/components/show-more";
import type { Result } from "@/lib/command";
import { useFocusOn } from "@/lib/focus";
import { useHeld } from "@/lib/pending";
import { useStoredRows } from "@/lib/replica";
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
  const params = {
    project_id: project.id,
    process_id: processId,
    process_version_id: version.id,
    final_state: "active",
    limit: 50,
  } as const;
  const query = useInfiniteQuery({ ...cases.infiniteListOptions(params), enabled: shown });
  const { data, error, hasNextPage } = query;
  const [open, setOpen] = useState<string | null>(null);
  // The row whose form was last opened, kept mounted while closed so Escape keeps nothing lost.
  const [form, setForm] = useState<{ id: string; round: number } | null>(null);
  // Where focus goes as the dialog closes: the row's Migrate, else where a move sent it.
  const returnTo = useRef<string | null>(null);
  // Cases moved while this page shows, left out before the list is read again.
  const [moved, setMoved] = useState<string[]>([]);
  const [announcement, setAnnouncement] = useState({ count: 0, lines: [] as string[] });
  const focusOn = useFocusOn();
  // The store keeps each row current, and hides one moved to another version wherever it moved.
  const held = useStoredRows(
    "case",
    useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]),
    { params },
  ).rows;
  const rows = data && held.filter((r) => !moved.includes(r.id));
  const listed = useHeld(rows);

  // A case moved elsewhere while its form is open takes the form with it.
  useEffect(() => {
    if (open === null || !rows || rows.some((r) => r.id === open)) return;
    returnTo.current = HEADING;
    setOpen(null);
    focusOn(HEADING);
  }, [open, rows, focusOn]);

  if (!shown) return null;

  const done = (row: CaseListItem, result: Result) => {
    const next = rows?.[(rows?.indexOf(row) ?? 0) + 1];
    returnTo.current = next ? openerId(next.id) : hasNextPage ? SHOW_MORE : HEADING;
    setOpen(null);
    setMoved((ids) => [...ids, row.id]);
    setAnnouncement(({ count }) => ({
      count: count + 1,
      lines: [...result.difference.sentences, ...(result.difference.unattended ?? [])],
    }));
    // The moved row leaves the list, and its dialog with it.
    focusOn(returnTo.current);
  };
  const formRow = form && rows?.find((r) => r.id === form.id);

  return (
    <section id="open-cases" aria-labelledby={HEADING} className="flex flex-col gap-2">
      <h3 id={HEADING} tabIndex={-1} className="font-medium outline-none">
        Open cases
      </h3>
      {!listed ? (
        <Pending error={error} what="open cases" lines={3} />
      ) : listed.length === 0 ? (
        <p className="text-muted-foreground">No open cases</p>
      ) : (
        <ul className="-mx-4 flex flex-col divide-y">
          {listed.map((row) => (
            <li key={row.id} className="flex flex-col gap-3 pr-4">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <CaseRow row={row} projectSlug={project.slug} showProcess={false} />
                </div>
                <Button
                  id={openerId(row.id)}
                  variant="outline"
                  size="sm"
                  touch
                  aria-haspopup="dialog"
                  onClick={() => {
                    returnTo.current = openerId(row.id);
                    if (form?.id !== row.id) setForm({ id: row.id, round: (form?.round ?? 0) + 1 });
                    setOpen(row.id);
                  }}
                >
                  Migrate
                  {/* On a phone the title takes the room; the name stays whole. */}
                  <span className="max-md:sr-only"> to version {current.number}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {formRow && (
        <MigrateForm
          key={`${formRow.id}-${form.round}`}
          row={formRow}
          version={current}
          label={`Migrate Case ${formRow.number}`}
          layer={{
            open: open === formRow.id,
            onOpenChange: (shown) => setOpen(shown ? formRow.id : null),
            onReset: () => setForm((was) => was && { ...was, round: was.round + 1 }),
            finalFocus: () => (returnTo.current ? document.getElementById(returnTo.current) : null),
            history: "own",
          }}
          onDone={(result) => done(formRow, result)}
        />
      )}
      <ShowMore pages={query} id={SHOW_MORE} />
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
