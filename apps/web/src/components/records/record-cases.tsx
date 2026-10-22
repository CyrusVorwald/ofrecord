import { useInfiniteQuery } from "@tanstack/react-query";
import { CaseRow } from "@/components/cases/case-row";
import { CasesAuditPackage } from "@/components/cases/cases-audit-package";
import { Pending } from "@/components/error-message";
import { Section } from "@/components/section";
import { ShowMore } from "@/components/show-more";
import { PinViewMenu } from "@/components/views/pinned-views";
import { defaultColumns } from "@/lib/case-list";
import { useStoredRows } from "@/lib/replica";
import { recordCases } from "@/lib/tables";

/** The case row's parts beside a record: all but its age, which the narrow column has no room for. */
const sideColumns = defaultColumns.filter((c) => c !== "updated");

/**
 * A record's cases in every project the reader can read (`list-record-cases`): those about it or
 * naming it in a current value, each the case list's row, newest first under a heading per project
 * when they are in several, as the server orders them, 50 at a time.
 */
export function RecordCases({
  recordId,
  name,
  className,
}: {
  recordId: string;
  name: string;
  /** The section's classes, where the page places it (OBJ-X4). */
  className?: string;
}) {
  const query = useInfiniteQuery(
    recordCases.infiniteListOptions({ record_id: recordId, limit: 50 }),
  );
  const { data, error } = query;
  const projects = data?.pages[0]?.projects ?? [];
  const rows = useStoredRows("case", data?.pages.flatMap((page) => page.items) ?? []).rows;
  const showProcess = new Set(rows.map((row) => row.process_id)).size > 1;
  return (
    <Section title="Cases" {...(className ? { className } : {})}>
      {!data ? (
        <Pending error={error} what="cases" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No cases</p>
      ) : (
        <div className="-mx-4 flex flex-col border-t md:-mx-8 xl:-mx-6">
          {projects.map((project) => {
            const shown = rows.filter((row) => row.project_id === project.id);
            if (shown.length === 0) return null;
            return (
              <div key={project.id}>
                {projects.length > 1 && (
                  <h3 className="border-b px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
                    {project.name} <span className="tabular-nums">{project.total}</span>
                  </h3>
                )}
                <ul aria-label={project.name} className="flex flex-col divide-y border-b">
                  {shown.map((row) => (
                    <li key={row.id}>
                      {/* Beside the record: its name is the page's, and the age is the list's. */}
                      <CaseRow
                        row={row}
                        projectSlug={project.slug}
                        showProcess={showProcess}
                        subject={name}
                        columns={sideColumns}
                      />
                    </li>
                  ))}
                </ul>
                <div className="px-4 pt-3 pb-1 empty:hidden">
                  <CasesAuditPackage
                    projectId={project.id}
                    filter={{ party_record_id: recordId }}
                  />
                </div>
                <div className="px-2 empty:hidden">
                  <PinViewMenu project={project} page={{ record_id: recordId }} />
                </div>
              </div>
            );
          })}
          <ShowMore pages={query} variant="ghost" />
        </div>
      )}
    </Section>
  );
}
