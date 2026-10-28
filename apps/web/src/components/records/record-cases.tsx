import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { CaseRow } from "@/components/cases/case-row";
import { Pending } from "@/components/error-message";
import { ListMenu } from "@/components/list-menu";
import { Section } from "@/components/section";
import { ShowMore } from "@/components/show-more";
import { PinViewMenu } from "@/components/views/pinned-views";
import { defaultColumns } from "@/lib/case-list";
import { watchPackage } from "@/lib/package-toast";
import { useStoredRows } from "@/lib/replica";
import { mayExport, mayRun, useSession } from "@/lib/session";
import { recordCases } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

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
                <div className="flex items-center gap-1 px-2 empty:hidden">
                  <PinViewMenu project={project} page={{ record_id: recordId }} />
                  <ProjectCasesMenu project={project} recordId={recordId} name={name} />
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

/**
 * The menu of a record's cases in one project (wave 7, RL-12): the audit package of those cases,
 * for whoever may generate one there, followed in a toast as the case list's is.
 */
function ProjectCasesMenu({
  project,
  recordId,
  name,
}: {
  project: { id: string; name: string };
  recordId: string;
  name: string;
}) {
  // A package of a party's cases is a bulk export: it needs export too (review S1).
  const session = useSession();
  const may =
    mayRun(session, "generate-cases-audit-package", project.id) && mayExport(session, project.id);
  const queryClient = useQueryClient();
  const generate = useWrite("generate-cases-audit-package", { invalidates: [] });
  if (!may) return null;
  return (
    <ListMenu
      label={`Actions for the cases in ${project.name}`}
      group={name}
      items={[
        {
          id: `cases-audit-package-${project.id}`,
          label: "Audit package for these cases",
          paletteLabel: `Audit package for ${name}'s cases in ${project.name}`,
          keywords: ["evidence", "auditor", "export"],
          pending: "Asking…",
          sends: true,
          run: () =>
            generate
              .mutateAsync({ project_id: project.id, filter: { party_record_id: recordId } })
              .then((row) => watchPackage(queryClient, row)),
        },
      ]}
    />
  );
}
