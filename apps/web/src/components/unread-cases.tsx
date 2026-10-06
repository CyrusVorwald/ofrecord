import type { UnreadCaseRow } from "@ofrecord/schemas";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { type Pages, ShowMore } from "@/components/show-more";
import type { useListNavigation } from "@/hooks/use-list-navigation";
import type { CaseSearch } from "@/lib/case";
import { formatAge, formatDate } from "@/lib/format";
import { type Project, useActorNames } from "@/lib/tables";

/** My work's Comments, its rows in the list `item` gives them a place in. */
export function UnreadCases({
  rows,
  total,
  projects,
  more,
  item,
  onMore,
}: {
  rows: UnreadCaseRow[];
  total: number;
  projects: Project[];
  more?: Pages | undefined;
  item: ReturnType<typeof useListNavigation>["itemProps"];
  onMore: () => void;
}) {
  const nameOf = useActorNames();
  const projectOf = (row: UnreadCaseRow) => projects.find((p) => p.id === row.project_id);
  const target = (row: UnreadCaseRow) =>
    ({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: projectOf(row)?.slug ?? "", caseId: row.case_id },
      search: { tab: "history" },
    }) as const;
  const navigate = useNavigate();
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
            link={{ ...target(row), ...item(row.case_id) }}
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
      <ShowMore pages={more} onMore={onMore} variant="ghost" />
    </>
  );
}

type WorkTarget = {
  to: "/projects/$projectSlug/cases/$caseId";
  params: { projectSlug: string; caseId: string };
  search: CaseSearch;
};

/** A section of My work: its heading when `titled`, with how many when `count` says, then its rows. */
export function WorkSection({
  name,
  titled,
  count,
  children,
}: {
  name: string;
  titled: boolean;
  count?: number | undefined;
  children: ReactNode;
}) {
  return (
    <>
      {titled && (
        <h2 className="border-b px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
          {name}
          {count !== undefined && (
            <>
              {" "}
              <span className="tabular-nums">{count}</span>
            </>
          )}
        </h2>
      )}
      <ul aria-label={name} className="flex flex-col divide-y border-b empty:hidden">
        {children}
      </ul>
    </>
  );
}

/** A row of My work: the title and beside it what it is about, then its parts, each before a dot, and when. */
export function WorkRow({
  link,
  title,
  aside,
  parts,
  when,
}: {
  link: WorkTarget & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  title: string;
  aside?: string | null;
  parts: (string | null | undefined)[];
  when: ReactNode;
}) {
  return (
    <li>
      <Link
        {...link}
        className="flex flex-col gap-0.5 px-4 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium">{title}</span>
          {aside && <span className="shrink-0">{aside}</span>}
        </span>
        <span className="flex flex-wrap gap-x-1.5 text-muted-foreground">
          {parts
            .filter((part) => part)
            .map((part) => (
              // One item with its dot, so a wrapped part never leaves the dot to start a line.
              <span key={part}>
                {part} <span aria-hidden>·</span>
              </span>
            ))}
          {when}
        </span>
      </Link>
    </li>
  );
}
