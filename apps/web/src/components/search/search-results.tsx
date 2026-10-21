import type { CaseListItem } from "@ofrecord/schemas";
import { MAX_SLUG_LENGTH } from "@ofrecord/schemas/slug";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { SearchIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { CaseRow } from "@/components/cases/case-row";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { ListGroup } from "@/components/list-rows";
import { PageLoading } from "@/components/page-loading";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { SEARCH_MS } from "@/lib/case-list";
import type { Project } from "@/lib/tables";

/**
 * Every case a search finds across the Projects the reader can read, as Linear's search page
 * answers one ranked list: under each Project, the Project whose best match ranks first leading,
 * each case in the server's order. j and k move through the rows.
 */
export function SearchResults({
  q,
  projects,
  items,
  total,
  error,
}: {
  q: string;
  projects: Project[];
  items: CaseListItem[] | undefined;
  total: number | undefined;
  error: unknown;
}) {
  const { itemProps } = useListNavigation(
    (items ?? []).map((row) => row.id),
    undefined,
    false,
    { primary: true },
  );
  if (!q) {
    return (
      <NotHere
        title="Search every case"
        description="Find a case by its number or by words in its title, in every project you can read."
        level={2}
      />
    );
  }
  if (error) return <ErrorMessage error={error} />;
  if (!items) return <PageLoading />;
  if (items.length === 0) return <NotHere title={`No cases match ${q}`} level={2} />;
  // The Projects in the order of their best match, which the server's order gives.
  const order = [...new Set(items.map((row) => row.project_id))];
  return (
    <>
      <p role="status" className="px-4 text-xs text-muted-foreground md:px-0">
        {total === 1 ? "1 case matches" : `${total} cases match`}
        {total !== undefined && total > items.length && `. The best ${items.length} are shown.`}
      </p>
      {order.map((id) => {
        const project = projects.find((p) => p.id === id);
        if (!project) return null;
        return (
          <ListGroup key={id} name={project.name} titled layout="divided">
            {items
              .filter((row) => row.project_id === id)
              .map((row) => (
                <li key={row.id} className="flex">
                  <CaseRow
                    row={row}
                    projectSlug={project.slug}
                    showProcess
                    {...itemProps(row.id)}
                  />
                </li>
              ))}
          </ListGroup>
        );
      })}
    </>
  );
}

/** The search field, bound to the page's `q` a moment after the last key, as the case list's is. */
export function SearchField({ q, onSearch }: { q: string; onSearch: (q: string) => void }) {
  const [text, setText] = useState(q);
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => onSearch(next), SEARCH_MS);
    return () => clearTimeout(timer);
  }, [text, q, onSearch]);
  return (
    <InputGroup className="max-md:h-11">
      <InputGroupAddon>
        <SearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        role="searchbox"
        aria-label="Search cases"
        placeholder="Search cases in every project"
        maxLength={MAX_SLUG_LENGTH}
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        data-touch
      />
    </InputGroup>
  );
}
