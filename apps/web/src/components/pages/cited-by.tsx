import type { ReferenceTargetKind } from "@ofrecord/schemas";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { ActorName } from "@/components/actor-name";
import { caseLabel } from "@/components/case-number";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { Section } from "@/components/section";
import { textLink } from "@/components/tab-link";
import { formatDate, grouped } from "@/lib/format";
import { type CitedBy as CitedByPage, citedByOptions } from "@/lib/pages";
import { type ProjectKey, projectKeys } from "@/lib/project-key";
import { projectList } from "@/lib/tables";

type Row = CitedByPage["items"][number];

/**
 * Where a citation stands, in words: the page and its case, or a comment or reason on a case, the
 * case named as every surface names it ("Case 4", "Case 4 in Purchasing" among several Projects).
 */
function placeOf(row: Row, keys: ReadonlyMap<string, ProjectKey>): string {
  const onCase =
    row.case_number === null
      ? ""
      : `, ${caseLabel(row.case_number, row.project_id === null ? undefined : keys.get(row.project_id))}`;
  if (row.source_kind === "page_revision") return `${row.page_title ?? "A page"}${onCase}`;
  if (row.source_kind === "comment_version") return `Comment${onCase}`;
  return `Reason${onCase}`;
}

function CitingPlace({
  row,
  keys,
  slug,
}: {
  row: Row;
  keys: ReadonlyMap<string, ProjectKey>;
  slug: string | undefined;
}) {
  const text = placeOf(row, keys);
  if (!slug || !row.case_id) return <span>{text}</span>;
  if (row.page_id)
    return (
      <Link
        to="/projects/$projectSlug/cases/$caseId/pages/$pageId"
        params={{ projectSlug: slug, caseId: row.case_id, pageId: row.page_id }}
        className={textLink}
      >
        {text}
      </Link>
    );
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId"
      params={{ projectSlug: slug, caseId: row.case_id }}
      search={{ tab: "history" }}
      className={textLink}
    >
      {text}
    </Link>
  );
}

function Citations({ items }: { items: Row[] }) {
  const projects = useQuery(projectList).data?.items;
  const keys = useMemo(() => projectKeys(projects ?? []), [projects]);
  return (
    <ul className="flex flex-col gap-3 text-sm">
      {items.map((row) => (
        <li key={row.reference_id} className="flex flex-col gap-0.5">
          <p className="text-pretty">{row.sentence}</p>
          <p className="flex flex-wrap gap-x-2 text-muted-foreground">
            <CitingPlace
              row={row}
              keys={keys}
              slug={projects?.find((p) => p.id === row.project_id)?.slug}
            />
            <span aria-hidden>·</span>
            <ActorName id={row.created_by_actor_id} />
            <span aria-hidden>·</span>
            <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * A Decision's Cited by, folded under its count in the decision's record, as GitHub folds a
 * thread's replies: nothing at all while nothing cites it.
 */
export function CitedByCount({ id }: { id: string }) {
  const read = useQuery(citedByOptions("decision", id)).data;
  const total = read?.total ?? read?.items.length ?? 0;
  if (!read || total === 0) return null;
  return (
    <Collapsible>
      <DisclosureTrigger>{`Cited by ${grouped(total)}`}</DisclosureTrigger>
      <CollapsibleContent className="pt-2">
        <Citations items={read.items} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Cited by (ADR 0016, section 2), as Obsidian's backlinks show the linking line: the count always
 * shown, then each citing sentence with where it stands, who wrote it, and when. Counted over what
 * the reader may read; the server leaves out the rest. A policy version's is "Cited in pages and
 * comments", shown only once something cites it, since its decisions are listed apart (AU-9).
 */
export function CitedBy({
  kind,
  id,
  title = "Cited by",
  quietWhenNone = false,
}: {
  kind: ReferenceTargetKind;
  id: string;
  title?: string;
  quietWhenNone?: boolean;
}) {
  const read = useQuery(citedByOptions(kind, id));
  const total = read.data?.total ?? read.data?.items.length;
  if (quietWhenNone && !total) return null;
  return (
    <Section
      title={title}
      actions={
        total === undefined ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">{total}</span>
        )
      }
    >
      {read.data && read.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing cites this yet.</p>
      ) : (
        <Citations items={read.data?.items ?? []} />
      )}
    </Section>
  );
}
