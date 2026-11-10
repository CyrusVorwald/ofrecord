import type { ReturnedItem } from "@ofrecord/schemas";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PauseIcon } from "lucide-react";
import { useMemo } from "react";
import { CaseNumber } from "@/components/case-number";
import {
  ListGroup,
  ListRow,
  RowAge,
  RowContent,
  RowEnds,
  RowReason,
  RowTitle,
} from "@/components/list-rows";
import { everyPage } from "@/lib/collections";
import { keys } from "@/lib/keys";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { projectList } from "@/lib/tables";

/**
 * What the reader returned that still waits for what they sent back, under the assignments so a
 * decision's reads reach it (owner decision 2026-10-21).
 */
export const returnedList = queryOptions({
  queryKey: keys.lists("assignments", { returned: true }),
  queryFn: ({ signal }) => everyPage("list-returned", {}, signal),
});

const groupNames: Record<ReturnedItem["waiting_on"], string> = {
  requester: "Waiting on the requester",
  others: "Waiting on others",
};

/**
 * My work's returned items (owner decision 2026-10-21; DocuSign's "Waiting for Others" beside
 * "Action Required"): what the reader sent back, below what waits on them, so a return never takes
 * a case out of sight. Each row is My work's own two lines with no control on it: the case, then
 * the requirement and what it waits for, with the paused deadline's mark and how long ago it was
 * returned. A return to a submission waits on the requester; any other on others. Shown only while
 * there is one; a row opens its case at the requirement.
 */
export function ReturnedGroup() {
  const items = useQuery(returnedList).data?.items ?? [];
  const projects = useQuery(projectList).data?.items;
  const keyed = useMemo(() => projectKeys(projects ?? []), [projects]);
  if (items.length === 0) return null;
  const groups = (["requester", "others"] as const).flatMap((on) => {
    const rows = items.filter((i) => i.waiting_on === on);
    return rows.length ? [{ on, rows }] : [];
  });
  return (
    <section aria-label="Returned by you" className="shrink-0 pb-2">
      {groups.map(({ on, rows }) => (
        <ListGroup key={on} name={groupNames[on]} titled count={rows.length} layout="inset">
          {rows.map((item) => (
            <ReturnedRow
              key={`${item.case_id}/${item.requirement_id}`}
              item={item}
              slug={projects?.find((p) => p.id === item.project_id)?.slug ?? ""}
              project={keyed.get(item.project_id)}
            />
          ))}
        </ListGroup>
      ))}
    </section>
  );
}

/** One returned requirement: its case, then what it waits for, with its paused deadline. */
function ReturnedRow({
  item,
  slug,
  project,
}: {
  item: ReturnedItem;
  slug: string;
  project: ProjectKey | undefined;
}) {
  return (
    <li className="flex flex-col">
      <ListRow
        render={
          <Link
            to="/projects/$projectSlug/cases/$caseId"
            params={{ projectSlug: slug, caseId: item.case_id }}
            search={{ requirement: item.requirement_id }}
          />
        }
      >
        <RowContent>
          <RowTitle>
            <CaseNumber
              number={item.case_number}
              project={project}
              className="text-muted-foreground"
            />
            <span data-row-title className="min-w-0 truncate font-medium">
              {item.case_title}
            </span>
          </RowTitle>
          <RowReason>
            {item.requirement_name}
            <span aria-hidden> · </span>
            <span className="sr-only">, </span>
            {item.waiting}
          </RowReason>
        </RowContent>
        <RowEnds>
          <RowAge at={item.returned_at} label="Returned on" />
          {item.due_sentence && (
            <span
              title={item.due_sentence}
              className="flex items-center gap-1 text-muted-foreground"
            >
              <PauseIcon aria-hidden className="size-3" />
              Paused
              <span className="sr-only">. {item.due_sentence}</span>
            </span>
          )}
        </RowEnds>
      </ListRow>
    </li>
  );
}
