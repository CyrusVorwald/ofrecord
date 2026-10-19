import { evidenceStates, evidenceWords, type QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import {
  type InfiniteData,
  keepPreviousData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useId } from "react";
import { NotHere } from "@/components/empty-states";
import { LoadError } from "@/components/error-message";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { ShowMore } from "@/components/show-more";
import { apiFetch, type Output } from "@/lib/api";
import { isFilter } from "@/lib/case-list";
import { formatAge, readInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useProject } from "@/lib/tables";

/**
 * The Decisions list (docs/client-architecture.md, The Decisions list; wave 6): where a drill on
 * decisions lands, and how a supervisor reads how decisions were made. Its filter is the case
 * query over decisions, in the address; a list's cases come as `case matches` their filter.
 */
interface DecisionsSearch {
  filter?: QueryFilter | undefined;
  as_of?: string | undefined;
}

export const Route = createFileRoute("/_app/projects/$projectSlug/decisions")({
  validateSearch: (search: Record<string, unknown>): DecisionsSearch => ({
    filter: isFilter(search.filter) ? search.filter : undefined,
    as_of: readInstant(search.as_of),
  }),
  component: DecisionsPage,
});

type Item = Output<"list-decisions">["items"][number];
type DecisionsQuery = UseInfiniteQueryResult<InfiniteData<Output<"list-decisions">>>;

const PAGE = 50;

/** The conditions the page's own control sets: how evidence was opened. */
const EVIDENCE = "evidence";

function DecisionsPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const input = {
    project_id: project.id,
    ...(search.filter ? { filter: search.filter } : {}),
    ...(search.as_of ? { as_of: search.as_of } : {}),
    limit: PAGE,
  };
  const query = useInfiniteQuery({
    queryKey: keys.decisions(project.id, input),
    queryFn: ({ pageParam, signal }) =>
      apiFetch(
        "list-decisions",
        { ...input, ...(pageParam ? { cursor: pageParam } : {}) },
        { signal },
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const first = query.data?.pages[0];
  const evidence = evidenceOf(search.filter);
  const setEvidence = (value: string) =>
    void navigate({ search: { ...search, filter: withEvidence(search.filter, value) } });
  return (
    <>
      <PageHeader crumbs={[{ label: project.name }, { label: "Decisions" }]}>
        {typeof first?.total === "number" && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {first.total}
            <span className="sr-only"> {first.total === 1 ? "decision" : "decisions"}</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">Decisions</h1>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm">
        <EvidenceChoice value={evidence} onChange={setEvidence} />
        {first?.filter_words && (
          <p className="flex-1 text-muted-foreground">
            <span className="sr-only">Filtered by </span>
            {first.filter_words}
          </p>
        )}
        {search.filter && (
          <Button
            variant="ghost"
            size="sm"
            touch
            onClick={() => void navigate({ search: { as_of: search.as_of } })}
          >
            Clear filters
          </Button>
        )}
      </div>
      <DecisionsBody
        query={query}
        filtered={search.filter !== undefined}
        projectSlug={project.slug}
      />
    </>
  );
}

/** The list, its loading and its error, an empty list's sentence, more pages, and the coverage. */
function DecisionsBody({
  query,
  filtered,
  projectSlug,
}: {
  query: DecisionsQuery;
  filtered: boolean;
  projectSlug: string;
}) {
  const first = query.data?.pages[0];
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div
      aria-busy={query.isPlaceholderData || undefined}
      className="flex flex-col transition-opacity aria-busy:opacity-60 md:min-h-0 md:flex-1 md:overflow-y-auto"
    >
      {!query.data ? (
        query.error ? (
          <LoadError what="The decisions" error={query.error} />
        ) : (
          <PageLoading />
        )
      ) : items.length === 0 ? (
        <div className="flex flex-1 p-6">
          <NotHere
            title={filtered ? "No decisions match these filters" : "No decisions yet"}
            level={2}
          />
        </div>
      ) : (
        <>
          <ul>
            {items.map((d) => (
              <DecisionRow key={d.id} decision={d} projectSlug={projectSlug} />
            ))}
          </ul>
          <div className="px-4 py-2 empty:hidden">
            <ShowMore pages={query} />
          </div>
          {first?.coverage && (
            <p className="px-4 py-3 text-xs text-muted-foreground">{first.coverage.note}</p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * One decision: "Case 1042 · Quote approval · Approve by Rowan Reviewer · 2 days ago · opened 2 of
 * 3 evidence · draft edited" (design 4.5), the row a link to its case.
 */
function DecisionRow({ decision: d, projectSlug }: { decision: Item; projectSlug: string }) {
  const parts = [
    d.requirement_name,
    `${d.outcome} by ${d.decided_by.name}${d.on_behalf_of ? ` for ${d.on_behalf_of.name}` : ""}`,
    formatAge(d.decided_at),
    d.evidence_named
      ? `opened ${d.evidence_opened} of ${d.evidence_named} evidence`
      : "no evidence named",
    ...(d.draft ? [d.draft === "sent_edited" ? "draft edited" : "draft sent as is"] : []),
    ...(d.how_identified === "agent" ? ["by an agent"] : []),
  ];
  return (
    <li className="border-b">
      <Link
        to="/projects/$projectSlug/cases/$caseId"
        params={{ projectSlug, caseId: d.case_id }}
        className="flex min-h-11 flex-wrap items-center gap-x-2 px-4 py-2 text-row hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="text-muted-foreground tabular-nums">Case {d.case_number}</span>
        <span className="truncate font-medium">{d.case_title}</span>
        <span className="w-full truncate text-muted-foreground md:w-auto md:flex-1">
          {parts.join(" · ")}
        </span>
      </Link>
    </li>
  );
}

function EvidenceChoice({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground">
        Evidence
      </label>
      <NativeSelect id={id} size="sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">Any</NativeSelectOption>
        {evidenceStates.map((s) => (
          <NativeSelectOption key={s} value={s}>
            {evidenceWords[s]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  );
}

/** The evidence state the filter's top level names, or none. */
function evidenceOf(filter: QueryFilter | undefined): string {
  const top = filter && "and" in filter ? filter.and : filter ? [filter] : [];
  const found = top.find((f) => "field" in f && f.field === EVIDENCE);
  return found && "value" in found && Array.isArray(found.value) ? String(found.value[0]) : "";
}

/** The filter with its evidence condition set to `value`, or dropped for none. */
function withEvidence(filter: QueryFilter | undefined, value: string): QueryFilter | undefined {
  const top = filter && "and" in filter ? filter.and : filter ? [filter] : [];
  const rest = top.filter((f) => !("field" in f && f.field === EVIDENCE));
  const next = value ? [...rest, { field: EVIDENCE, op: "any_of" as const, value: [value] }] : rest;
  return next.length === 0 ? undefined : next.length === 1 ? next[0] : { and: next };
}
