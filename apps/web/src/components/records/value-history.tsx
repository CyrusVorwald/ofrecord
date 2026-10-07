import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ActorName } from "@/components/actor-name";
import { ErrorMessage } from "@/components/error-message";
import { ShowMore } from "@/components/show-more";
import { textLink } from "@/components/tab-link";
import { formatInstant } from "@/lib/format";
import { projectList, recordHistory } from "@/lib/tables";

/** How a value arrived, when not through the web app. */
const channels: Record<string, string> = {
  api: "Through the API",
  email: "By email",
  mcp: "Through an agent",
  import: "Imported",
};

// On a phone the links lead the line, so the plain parts wrap below them evenly.
export function ValueHistory({ recordId, asOf }: { recordId: string; asOf: string | undefined }) {
  const query = useInfiniteQuery(
    recordHistory.infiniteListOptions({
      record_id: recordId,
      ...(asOf ? { as_of: asOf } : {}),
      limit: 50,
    }),
  );
  const slugById = useQuery({
    ...projectList,
    select: (page) => new Map(page.items.map((p) => [p.id, p.slug])),
  }).data;
  const { data, error } = query;
  if (!data)
    return error ? (
      <ErrorMessage error={error} />
    ) : (
      <div aria-busy="true" className="flex flex-col gap-2">
        <span className="sr-only">Loading the history</span>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <ol aria-label="Value history" className="flex flex-col divide-y">
        {data.pages
          .flatMap((page) => page.items)
          .map((v) => {
            const projectSlug = v.project_id && slugById?.get(v.project_id);
            return (
              <li key={v.id} className="flex flex-col gap-0.5 py-2.5">
                <p className="flex flex-wrap gap-x-2">
                  <span className="font-medium">{v.attribute_name}</span>
                  <span className="wrap-anywhere">{v.text}</span>
                </p>
                <p className="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground max-md:items-center">
                  <span>
                    From{" "}
                    <Link to="." search={{ as_of: v.active_from }} className={textLink}>
                      <span className="sr-only">the record as of </span>
                      <time dateTime={v.active_from}>{formatInstant(v.active_from)}</time>
                    </Link>
                  </span>
                  <span className="max-md:order-1">
                    {v.active_until ? (
                      <>
                        Until <time dateTime={v.active_until}>{formatInstant(v.active_until)}</time>
                      </>
                    ) : (
                      "Current"
                    )}
                  </span>
                  <span className="max-md:order-1">
                    Set by <ActorName id={v.created_by_actor_id} />
                  </span>
                  {v.case_id && projectSlug && (
                    <Link
                      to="/projects/$projectSlug/cases/$caseId"
                      params={{ projectSlug, caseId: v.case_id }}
                      className={textLink}
                    >
                      Case {v.case_number}
                    </Link>
                  )}
                  {v.channel !== "web" && (
                    <span className="max-md:order-1">{channels[v.channel] ?? v.channel}</span>
                  )}
                </p>
              </li>
            );
          })}
      </ol>
      <ShowMore pages={query} />
    </div>
  );
}
