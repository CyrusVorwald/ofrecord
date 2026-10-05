import type { UnreadCaseRow } from "@ofrecord/schemas";
import { useMemo } from "react";
import { useWorkList, WorkRow, WorkSection } from "@/components/assignment-list";
import { usePaletteGroups } from "@/components/shell/command-palette";
import type { Pages } from "@/components/show-more";
import { formatAge, formatDate } from "@/lib/format";
import { type Project, useActorNames } from "@/lib/tables";

export function UnreadCases({
  rows,
  total,
  projects,
  more,
}: {
  rows: UnreadCaseRow[];
  total: number;
  projects: Project[];
  more?: Pages;
}) {
  const nameOf = useActorNames();
  const projectOf = (row: UnreadCaseRow) => projects.find((p) => p.id === row.project_id);
  const target = (row: UnreadCaseRow) =>
    ({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: projectOf(row)?.slug ?? "", caseId: row.case_id },
      search: { tab: "history" },
    }) as const;
  const { navigate, link, showMore } = useWorkList(rows, (row) => row.case_id, target, more);
  usePaletteGroups(
    useMemo(
      () => [
        {
          value: "Comments",
          items: rows.map((row) => ({
            value: `comments:${row.case_id}`,
            label: `Comments on Case ${row.number}`,
            detail: row.title,
            keywords: ["unread", "comment", row.title],
            run: () => navigate(target(row)),
          })),
        },
      ],
      [rows, projects, navigate],
    ),
  );
  if (rows.length === 0) return null;
  return (
    <>
      <WorkSection name="Comments" titled count={total}>
        {rows.map((row) => (
          <WorkRow
            key={row.case_id}
            link={link(row)}
            title={row.title}
            parts={[
              `Case ${row.number}`,
              projects.length > 1 ? projectOf(row)?.name : undefined,
              `${row.unread} unread`,
              `last by ${nameOf(row.last_author_actor_id) ?? "Unknown"}`,
            ]}
            when={
              <time dateTime={row.last_comment_at} className="whitespace-nowrap">
                <span aria-hidden>{formatAge(row.last_comment_at)}</span>
                <span className="sr-only">on {formatDate(row.last_comment_at)}</span>
              </time>
            }
          />
        ))}
      </WorkSection>
      {showMore}
    </>
  );
}
