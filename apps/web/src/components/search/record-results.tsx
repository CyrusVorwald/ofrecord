import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { rowLink } from "@/components/list-rows";
import { PageLoading } from "@/components/page-loading";
import { SearchEverything } from "@/components/search/search-results";
import { useListNavigation } from "@/hooks/use-list-navigation";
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
  const { itemProps } = useListNavigation(
    (items ?? []).map((r) => r.id),
    undefined,
    false,
    { primary: true },
  );
  if (!q) return <SearchEverything />;
  if (error) {
    return (
      <div className="px-4 py-6 md:px-8">
        <ErrorMessage error={error} />
      </div>
    );
  }
  if (!items) return <PageLoading />;
  if (items.length === 0) {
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
          if (!project) return null;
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
