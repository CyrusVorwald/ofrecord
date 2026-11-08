import type { CaseListItem } from "@ofrecord/schemas";
import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { buttonVariants } from "@ofrecord/ui/components/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { Link } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { CaseRow } from "@/components/cases/case-row";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { ListGroup } from "@/components/list-rows";
import { PageLoading } from "@/components/page-loading";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { SEARCH_MS } from "@/lib/case-list";
import { counted, noun } from "@/lib/format";
import type { Project } from "@/lib/tables";

/** The cases found, under each Project, the Project whose best match ranks first leading. */
function grouped(items: CaseListItem[], projects: Project[]) {
  const groups: { project: Project; rows: CaseListItem[] }[] = [];
  for (const row of items) {
    const project = projects.find((p) => p.id === row.project_id);
    if (!project) continue;
    const group = groups.find((g) => g.project.id === project.id);
    if (group) group.rows.push(row);
    else groups.push({ project, rows: [row] });
  }
  return groups;
}

/**
 * Every case a search finds across the Projects the reader can read, as Linear's search page
 * answers one ranked list: under each Project, each case in the server's order, each row as the
 * case list draws it across the page's width. j and k move through the rows drawn.
 */
export function SearchResults({
  q,
  projects,
  items,
  total,
  error,
  records,
}: {
  q: string;
  projects: Project[];
  items: CaseListItem[] | undefined;
  total: number | undefined;
  error: unknown;
  /** How many records the same search finds, which an empty list of cases offers (RL-10). */
  records?: number | undefined;
}) {
  const groups = grouped(items ?? [], projects);
  const itemProps = useFoundRows(groups.flatMap((g) => g.rows.map((row) => row.id)));
  const waiting = searchState(q, error, items);
  if (waiting) return waiting;
  if (!items?.length) {
    return (
      <div className="flex flex-1 p-6">
        <NotHere
          title={`No cases match ${q}`}
          level={2}
          description={records ? `${matchCount(records, "records")}.` : undefined}
          action={
            records ? (
              <Link
                to="/search"
                search={{ q, type: "records" }}
                replace
                className={buttonVariants({ variant: "outline", touch: true })}
              >
                Show {noun(records, "the record", "records")}
              </Link>
            ) : undefined
          }
        />
      </div>
    );
  }
  // The process shows where the cases found run under several, as the case list's rows do.
  const showProcess = new Set(items.map((row) => row.process_id)).size > 1;
  return (
    <>
      {groups.map(({ project, rows }) => (
        <ListGroup key={project.id} name={project.name} titled count={rows.length}>
          {rows.map((row) => (
            <li key={row.id} className="group/row relative flex items-stretch">
              <CaseRow
                row={row}
                projectSlug={project.slug}
                showProcess={showProcess}
                {...itemProps(row.id)}
              />
            </li>
          ))}
        </ListGroup>
      ))}
      {total !== undefined && total > items.length && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          The best {items.length} of {total} are shown. Add words to narrow the search.
        </p>
      )}
    </>
  );
}

/** The rows a tab of the search page found, which j and k move through, the page's one list. */
export const useFoundRows = (ids: string[]) =>
  useListNavigation(ids, undefined, false, { primary: true }).itemProps;

/**
 * What a tab of the search page shows before it has its rows: what it searches with nothing typed,
 * why the search failed, or that it is being read; nothing once the rows are in.
 */
export function searchState(q: string, error: unknown, items: readonly unknown[] | undefined) {
  if (!q) return <SearchEverything />;
  if (error)
    return (
      <div className="px-4 py-6 md:px-8">
        <ErrorMessage error={error} />
      </div>
    );
  if (!items) return <PageLoading what="search results" />;
  return undefined;
}

/** What the search page says before anything is typed. */
function SearchEverything() {
  return (
    <div className="flex flex-1 p-6">
      <NotHere
        title="Search cases and records"
        description="Find a case by its number or by words in its title, or a record by its name, in every project you can read."
        level={2}
      />
    </div>
  );
}

/** How many cases, or records, match, said once they have. */
export const matchCount = (total: number | undefined, what: "cases" | "records" = "cases") => {
  if (total === undefined) return "";
  return `${counted(total, what === "cases" ? "case" : "record")} ${noun(total, "matches", "match")}`;
};

/**
 * The search field, bound to the page's `q` a moment after the last key, as the case list's is.
 * A search the address changes from elsewhere (the palette, Back) shows in the field, and is
 * never sent back over.
 */
export function SearchField({ q, onSearch }: { q: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(q);
  const [seen, setSeen] = useState(q);
  if (q !== seen) {
    setSeen(q);
    if (q !== text.trim()) setText(q);
  }
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => onSearch(next), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [text, q, onSearch]);
  return (
    <InputGroup className="pointer-coarse:h-11 md:w-80">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        role="searchbox"
        aria-label="Search cases and records"
        placeholder="Search cases and records in every project"
        maxLength={SEARCH_QUERY_MAX}
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        data-touch
      />
    </InputGroup>
  );
}
