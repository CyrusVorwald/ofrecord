import { buttonVariants } from "@ofrecord/ui/components/button";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CaseRow } from "@/components/cases/case-row";
import { Pending } from "@/components/error-message";
import { ListMenu } from "@/components/list-menu";
import { Section } from "@/components/section";
import { ShowMore } from "@/components/show-more";
import { PinViewMenu } from "@/components/views/pinned-views";
import { defaultColumns } from "@/lib/case-list";
import { watchPackage } from "@/lib/package-toast";
import { useHeld } from "@/lib/pending";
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
  party = false,
  className,
}: {
  recordId: string;
  name: string;
  /** A Party's record, whose cases each Project's case list filters by (records-lists RL-15). */
  party?: boolean;
  /** The section's classes, where the page places it (OBJ-X4). */
  className?: string;
}) {
  const query = useInfiniteQuery(
    recordCases.infiniteListOptions({ record_id: recordId, limit: 50 }),
  );
  const { data, error } = query;
  const held = useHeld(data);
  const projects = data?.pages[0]?.projects ?? [];
  const rows = useStoredRows("case", data?.pages.flatMap((page) => page.items) ?? []).rows;
  const showProcess = new Set(rows.map((row) => row.process_id)).size > 1;
  const total = data?.pages[0]?.total;
  return (
    <Section
      // "Cases 2", as People counts its own, and Attio's related lists do (RL-15).
      title={
        <>
          Cases
          {typeof total === "number" && total > 0 && (
            <>
              {" "}
              <span className="tabular-nums">{total}</span>
            </>
          )}
        </>
      }
      actions={
        party && projects.length === 1 && projects[0] ? (
          <OpenInCaseList project={projects[0]} recordId={recordId} />
        ) : undefined
      }
      {...(className ? { className } : {})}
    >
      {!held ? (
        <Pending error={error} what="cases" lines={3} />
      ) : rows.length === 0 ? (
        // Only the cases the reader can read are counted, so it says no more than that (RL-15).
        <p className="text-sm text-muted-foreground">No cases you can see</p>
      ) : (
        <div className="-mx-4 flex flex-col border-t md:-mx-8 xl:-mx-6">
          {projects.map((project) => {
            const shown = rows.filter((row) => row.project_id === project.id);
            if (shown.length === 0) return null;
            return (
              <div key={project.id}>
                {projects.length > 1 && (
                  <div className="flex items-center justify-between gap-2 border-b pr-2">
                    <h3 className="px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
                      {project.name} <span className="tabular-nums">{project.total}</span>
                    </h3>
                    {party && <OpenInCaseList project={project} recordId={recordId} />}
                  </div>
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
 * A Party's cases in one Project's case list, every state, filtered by the Party (RL-15), where
 * they can be filtered further, grouped, exported, or picked, as Attio's related list opens its own.
 */
function OpenInCaseList({
  project,
  recordId,
}: {
  project: { slug: string; name: string };
  recordId: string;
}) {
  return (
    <Link
      to="/projects/$projectSlug/cases"
      params={{ projectSlug: project.slug }}
      search={{ view: "all", party_record_id: recordId }}
      aria-label={`Open in case list of ${project.name}`}
      className={buttonVariants({ variant: "ghost", size: "sm", touch: true })}
    >
      Open in case list
    </Link>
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
