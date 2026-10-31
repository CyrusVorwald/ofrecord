import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { rowLink } from "@/components/list-rows";
import { searchState, useFoundRows } from "@/components/search/search-results";
import type { Output } from "@/lib/api";
import type { Project } from "@/lib/tables";

export type FoundRecord = Output<"search-records">["items"][number];

/**
 * The records a search finds across every open Project the reader can read (records-lists RL-10),
 * as Linear's search page lists another type under its own tab: one ranked list, each row the
 * record's name, then its object and, where the reader sees several Projects, its Project. A
 * record of the Organization's, a Party, opens under the first Project the reader reads, as every
 * Project shows it. j and k move through the rows.
 */
export function RecordResults({
  q,
  projects,
  items,
  total,
  error,
}: {
  q: string;
  projects: Project[];
  items: FoundRecord[] | undefined;
  total: number | undefined;
  error: unknown;
}) {
  const itemProps = useFoundRows((items ?? []).map((r) => r.id));
  const waiting = searchState(q, error, items);
  if (waiting) return waiting;
  if (!items?.length) {
    return (
      <div className="flex flex-1 p-6">
        <NotHere title={`No records match ${q}`} level={2} />
      </div>
    );
  }
  const several = projects.length > 1;
  return (
    <>
      <ul aria-label="Records" className="flex flex-col divide-y border-b">
        {items.map((record) => {
          const project = record.project_id
            ? projects.find((p) => p.id === record.project_id)
            : projects[0];
          // A record no project of the reader's shows has no page to open: it is named, and why.
          if (!project)
            return (
              <li
                key={record.id}
                className="flex min-h-11 flex-col justify-center gap-0.5 px-4 py-2 md:px-8"
              >
                <span className="truncate font-medium">{record.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {record.object_name} · Opens in a project, and you read none
                </span>
              </li>
            );
          const where = record.project_id && several ? ` · ${project.name}` : "";
          return (
            <li key={record.id}>
              <Link
                to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
                params={{
                  projectSlug: project.slug,
                  objectSlug: record.object_slug,
                  recordId: record.id,
                }}
                {...itemProps(record.id)}
                className={cn(rowLink, "flex min-h-11 flex-col justify-center gap-0.5 md:px-8")}
              >
                <span className="truncate font-medium">{record.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {record.object_name}
                  {where}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {total !== undefined && total > items.length && (
        <p className="px-4 py-3 text-xs text-muted-foreground md:px-8">
          The best {items.length} of {total} are shown. Add words to narrow the search.
        </p>
      )}
    </>
  );
}
