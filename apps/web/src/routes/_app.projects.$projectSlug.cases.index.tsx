import { Button } from "@ofrecord/ui/components/button";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { keepPreviousData, useInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { CaseList, type ListPlaces } from "@/components/cases/case-list";
import { CaseListMenu, usePermittedCaseExport } from "@/components/cases/case-list-menu";
import type { DisplayProps } from "@/components/cases/display-menu";
import { FilterBar, focusFilter } from "@/components/cases/filter-bar";
import { NewCaseLink } from "@/components/cases/new-case-link";
import type { ViewMenuOf } from "@/components/cases/view-menu";
import { useViewsBar, ViewsBar } from "@/components/cases/views-bar";
import { EnableTemplateLink, NotHere } from "@/components/empty-states";
import { LoadError, RouteLoadError } from "@/components/error-message";
import { type Beyond, HiddenByFilters } from "@/components/hidden-by-filters";
import { InsightsBeside, InsightsToggle } from "@/components/insights/list-insights";
import { ListLoading, PageLoading } from "@/components/page-loading";
import { PageHeader, ProjectListLoading } from "@/components/shell/page-header";
import { NEW_CASE_KEY, useActions } from "@/lib/actions";
import type { Output } from "@/lib/api";
import {
  all,
  bareViewLink,
  type CasesSearch,
  displayOf,
  draftViewName,
  emptyTitle,
  type ListDisplay,
  listInput,
  openView,
  outsideInput,
  packageFilter,
  sameList,
  searchEverywhere,
  type View,
  validateCasesSearch,
  viewFrom,
  withoutFilters,
} from "@/lib/case-list";
import { shownDisplay, useListDisplay, useSetDefault, viewPreferences } from "@/lib/display";
import { arrives, restoreOnArrival, useFilterMemory } from "@/lib/filter-memory";
import { counted, formatInstant, grouped, noun } from "@/lib/format";
import { hiddenCount, useListCount } from "@/lib/hidden";
import { startableProcesses } from "@/lib/intake";
import { newCaseOver, useStartHere } from "@/lib/new-case";
import { useCaseFields } from "@/lib/query-fields";
import { QueryWhenContext, queryWhen } from "@/lib/query-when";
import { useStoredRows } from "@/lib/replica";
import { useSettled } from "@/lib/settled";
import { cases, processList, useProject } from "@/lib/tables";
import { useViewRows, viewList } from "@/lib/views";

/**
 * A Project's cases as the address says: which View, which search and filters, what order and
 * grouping. The page waits for its reads when it opens; a change of filter shows the list as it
 * was until the new one is read, so the controls answer at once.
 */
export const Route = createFileRoute("/_app/projects/$projectSlug/cases/")({
  validateSearch: validateCasesSearch,
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient, project }, deps, cause, params }) => {
    // The display is the reader's own over the View's, so both are read before the list.
    const [views, preferences] = await Promise.all([
      queryClient.ensureQueryData(viewList(project.id)),
      queryClient.ensureQueryData(viewPreferences(project.id)),
    ]);
    const view = viewFrom(deps, views.items);
    // A bare link to a View, a favorite's, opens the View's list on arriving (CL-7): entering the
    // page, or pressed on it while another View shows (web-16). A preload reads the list its
    // click would show, and redirects nothing.
    const bare = arrives(project.id, view, cause) ? bareViewLink(deps, views.items) : null;
    if (bare && cause !== "preload")
      throw redirect({
        to: "/projects/$projectSlug/cases",
        params: { projectSlug: params.projectSlug },
        search: bare,
        replace: true,
      });
    const linked = bare ?? deps;
    // The View's remembered filter comes back before the list is read (A-6); a preload reads the
    // list that arrival shows, and redirects nothing.
    const restored = restoreOnArrival(queryClient, project.id, linked, view, cause);
    if (restored && cause !== "preload")
      throw redirect({
        to: "/projects/$projectSlug/cases",
        params: { projectSlug: params.projectSlug },
        search: restored,
        replace: true,
      });
    const shown = restored ?? linked;
    const list = cases.infiniteListOptions(
      listInput(project.id, shown, shownDisplay(shown, view, preferences)),
    );
    if (cause === "stay") return void queryClient.prefetchInfiniteQuery(list);
    await Promise.all([
      queryClient.ensureInfiniteQueryData(list),
      queryClient.ensureQueryData(processList(project.id)),
      queryClient.ensureQueryData(startableProcesses(project.id)),
    ]);
  },
  pendingComponent: LoadingFrame,
  errorComponent: ({ error }) => (
    <Page>
      <RouteLoadError what="The cases" error={error} />
    </Page>
  ),
  component: CasesPage,
});

function CasesPage() {
  const project = useProject();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const go = useCallback(
    (next: CasesSearch, options?: { replace?: boolean }) =>
      void navigate({ search: next, ...options }),
    [navigate],
  );
  const view = viewFrom(
    search,
    useViewRows(useSuspenseQuery(viewList(project.id)).data.items, project.id),
  );
  const { display, displayProps, fields } = useDisplay(project.id, view, search, go);
  useFilterMemory(project.id, view, search);
  const phone = useIsMobile();
  // The views bar's acts and its View's menu: the bar's, the phone's list menu's (S9), the palette's.
  const viewsBar = useViewsBar({
    projectId: project.id,
    projectName: project.name,
    search,
    go,
    display,
    phone,
  });
  const input = listInput(project.id, search, display);
  const query = useInfiniteQuery({
    ...cases.infiniteListOptions(input),
    placeholderData: keepPreviousData,
  });
  const { data, error, isPlaceholderData } = query;
  // The rows shown while a changed list is read are the list before it: they are grouped and drawn
  // by the display they were read with, never by new keys over old rows (RL-3).
  const shownDisplay = useSettled(display, isPlaceholderData);
  // The cases picked in the list, which its menu exports in place of the whole list (RL-1).
  const [picked, setPicked] = useState<readonly string[]>([]);
  // What the filter adds to the View's, in the chips' words, which a new View's name is drafted from.
  const [words, setWords] = useState<string[]>([]);
  const exportCases = usePermittedCaseExport(project.id, input, view.name);
  const { mayStart, mayEnable } = useStartHere();
  useActions(
    mayStart
      ? [
          {
            id: "new-case",
            label: "New case",
            key: NEW_CASE_KEY,
            scope: "page",
            kind: "navigate",
            run: () => navigate(newCaseOver(project.slug)),
          },
        ]
      : [],
  );
  // The store keeps each row shown current; the read says which rows the list holds, in order. The
  // previous list, shown while a changed one is read, is judged by nothing it does not say itself.
  const stored = useStoredRows(
    "case",
    useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]),
    query.isPlaceholderData ? {} : { params: input },
  );
  const { hidesRows, beyond } = useHiddenRows(project.id, search, view, display, {
    shown: isPlaceholderData ? undefined : countLeft(data?.pages[0]?.total, stored.hidden),
    go,
  });
  if (!data) {
    return (
      <Page>
        {error ? (
          <LoadError what="The cases" error={error} retry={() => query.refetch()} />
        ) : (
          <PageLoading />
        )}
      </Page>
    );
  }
  const { rows, hidden } = stored;
  const first = data.pages[0];
  const when = queryWhen(search.as_of, first?.coverage?.time_zone);
  const filter = packageFilter(search);
  // Back to the View's own list, or to every case for All.
  const unfiltered = view.id === "all" ? withoutFilters(search) : openView(view.id, view.search);
  const empty = () => {
    const why = emptyTitle(search, view, project.name);
    if (why.kind === "none") {
      return (
        <NotHere
          title={why.title}
          description="Cases started in this project appear here."
          level={2}
          action={
            (mayStart && <NewCaseLink projectSlug={project.slug} />) ||
            (mayEnable && <EnableTemplateLink projectSlug={project.slug} />)
          }
        />
      );
    }
    const { q: _q, ...unsearched } = search;
    const clear = {
      search: { words: "Clear search", to: unsearched },
      filters: { words: "Clear filters", to: unfiltered },
      view: undefined,
    }[why.kind];
    return (
      <NotHere
        title={why.title}
        level={2}
        description={why.kind === "search" && beyond && outsideWords(beyond)}
        action={
          <>
            {why.kind === "search" && beyond && (
              <Button variant="outline" onClick={beyond.onShowAll} touch>
                Show all
              </Button>
            )}
            {clear && (
              <Button
                variant={why.kind === "search" && beyond ? "ghost" : "outline"}
                onClick={() => {
                  go(clear.to);
                  focusFilter();
                }}
                touch
              >
                {clear.words}
              </Button>
            )}
          </>
        }
      />
    );
  };
  return (
    <Page
      total={
        isPlaceholderData || typeof first?.total !== "number" ? undefined : first.total - hidden
      }
      insights={search.insights !== undefined}
      onInsights={(open) => {
        const { insights: _closed, ...rest } = search;
        go(open ? { ...rest, insights: "open" } : rest);
      }}
    >
      <InsightsBeside
        project={project}
        view={view}
        search={search}
        display={display}
        fields={fields}
        go={go}
      >
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 md:block md:border-b-0 md:p-0">
          <ViewsBar
            projectId={project.id}
            search={search}
            go={go}
            projectName={project.name}
            draftName={draftViewName(words, search.q)}
            {...viewsBar}
          />
          {viewsBar.menu.layers}
          <QueryWhenContext value={when}>
            <FilterBar
              projectId={project.id}
              search={search}
              cleared={unfiltered}
              go={go}
              display={displayProps}
              fields={fields}
              onWords={setWords}
              menu={
                <CaseListMenu
                  projectId={project.id}
                  input={input}
                  listName={view.name}
                  packageFilter={rows.length > 0 ? filter : undefined}
                  total={settledTotal(isPlaceholderData, first?.total)}
                  picked={picked}
                  asOf={search.as_of}
                  onAsOf={(as_of) => go(as_of ? { ...search, as_of } : unlinkedAsOf(search))}
                  lead={leadOf(phone, viewsBar.menu)}
                />
              }
            />
          </QueryWhenContext>
          {search.as_of && (
            <AsOf
              at={search.as_of}
              note={first?.coverage?.note}
              onNow={() => {
                const { as_of: _now, ...rest } = search;
                go(rest);
              }}
            />
          )}
        </div>
        <div
          aria-busy={isPlaceholderData || undefined}
          className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto"
        >
          <ListLoading active={isPlaceholderData} what="cases" />
          {rows.length > 0 ? (
            <>
              <CaseList
                rows={rows}
                list={JSON.stringify(input)}
                pending={isPlaceholderData}
                projectSlug={project.slug}
                display={shownDisplay}
                places={placesOf(data.pages)}
                columnNames={Object.fromEntries(fields.map((f) => [f.key, f.name]))}
                more={isPlaceholderData ? undefined : query}
                onPicked={setPicked}
                onExport={exportCases}
                asOf={search.as_of !== undefined}
              />
              <HiddenByFilters
                count={hidesRows}
                noun={["case", "cases"]}
                onClear={() => {
                  go(unfiltered);
                  focusFilter();
                }}
                beyond={beyond}
              />
            </>
          ) : (
            <div className="flex flex-1 p-6">{empty()}</div>
          )}
        </div>
      </InsightsBeside>
    </Page>
  );
}

/**
 * The list's header while it loads, with New case for a reader who may, as the page's. The router
 * keeps a pending state, and any function of this file it shares with the page, in the code every
 * page loads first (quality web-7, K-12), so it shares none and draws nothing that imports Insights.
 */
function LoadingFrame() {
  const { slug } = useProject();
  const { mayStart } = useStartHere();
  return (
    <ProjectListLoading
      title="Cases"
      actions={mayStart && <NewCaseLink projectSlug={slug} header />}
    />
  );
}

/**
 * The header names the list and how many cases match, offers a new case to a reader who may, and
 * the Insights pane beside the list (wave 6), as Linear's details pane toggles at the header's end.
 */
function Page({
  total,
  insights,
  onInsights,
  children,
}: {
  total?: number | undefined;
  insights?: boolean;
  onInsights?: (open: boolean) => void;
  children: ReactNode;
}) {
  const project = useProject();
  const { mayStart } = useStartHere();
  return (
    <>
      <PageHeader
        crumbs={[{ label: project.name }, { label: "Cases" }]}
        actions={
          <>
            {onInsights && <InsightsToggle open={insights === true} onOpen={onInsights} />}
            {mayStart && <NewCaseLink projectSlug={project.slug} header />}
          </>
        }
      >
        {total !== undefined && (
          <span className="text-sm text-muted-foreground tabular-nums">
            {grouped(total)}
            <span className="sr-only"> {noun(total, "case")}</span>
          </span>
        )}
      </PageHeader>
      <h1 className="sr-only">Cases</h1>
      {children}
    </>
  );
}

/**
 * The View's own list, with the search, while the filters differ from the View's, whose count less
 * the list's is what the filters hide (Linear); undefined while they are the View's.
 */
const viewInput = (
  projectId: string,
  search: CasesSearch,
  viewSearch: CasesSearch,
  display: ListDisplay,
) =>
  sameList(search, viewSearch)
    ? undefined
    : listInput(
        projectId,
        {
          ...viewSearch,
          ...(search.q ? { q: search.q } : {}),
          ...(search.as_of ? { as_of: search.as_of } : {}),
        },
        display,
      );

/** What every page read says of its rows' groups and columns, the first page's totals with them. */
function placesOf(pages: Output<"list-cases">[]): ListPlaces {
  const merge = (pick: (p: Output<"list-cases">) => Record<string, unknown> | null) =>
    Object.assign({}, ...pages.map((p) => pick(p) ?? {}));
  return {
    groupTotals: pages[0]?.group_totals ?? null,
    subGroupTotals: pages[0]?.sub_group_totals ?? null,
    groupKeys: merge((p) => p.group_keys),
    subGroupKeys: merge((p) => p.sub_group_keys),
    placements: pages[0]?.placements ? pages.flatMap((p) => p.placements ?? []) : null,
    columnValues: merge((p) => p.column_values),
  };
}

/**
 * The list's display and the Display menu's props: the reader's own over the View's, an address's
 * over both; a change is the reader's, and drops what the address carried, so the menu says what
 * shows. Set default for everyone saves it to the View, for whoever may change it.
 */
function useDisplay(
  projectId: string,
  view: View,
  search: CasesSearch,
  go: (next: CasesSearch, options?: { replace?: boolean }) => void,
) {
  const project = useProject();
  const own = useListDisplay(projectId, view);
  const fields = useCaseFields(projectId, true).fields;
  const display = displayOf(search, own.display);
  const linked = Object.keys(displayOf(search, {} as ListDisplay)).length > 0;
  const unlinked = () => {
    const {
      sort: _s,
      sort_attribute: _sa,
      direction: _d,
      group: _g,
      group_attribute: _ga,
      sub_group: _sg,
      sub_group_attribute: _sga,
      ...rest
    } = search;
    return rest;
  };
  const row = view.row;
  // The reader's own display goes back to the View's once the server has made it everyone's.
  const setDefault = useSetDefault(projectId, project.name, row, () => {
    own.reset();
    if (linked) go(unlinked(), { replace: true });
  });
  const displayProps: DisplayProps = {
    display,
    differs: own.differs || linked,
    fields,
    onChange: (change) => {
      own.change({ ...display, ...change });
      if (linked) go(unlinked(), { replace: true });
    },
    onReset: () => {
      own.reset();
      if (linked) go(unlinked(), { replace: true });
    },
    defaultFor: setDefault.defaultFor,
    onSetDefault:
      setDefault.setDefault && row
        ? (then) => setDefault.setDefault?.({ ...row.definition, ...display }, then)
        : undefined,
    setDefaultState: setDefault,
  };
  return { display, displayProps, fields };
}

/**
 * How many cases the filters added to the View hide, and, while a search is typed, how many more
 * it finds outside the View's own filters, as All lists them, with the way to them (RL-19): two
 * count reads of one row. The second carries only the search, the instant and All's finished
 * cases, and waits until the list's own read has answered, kept a minute per search, so typing
 * adds no full read per key (review S5). `shown` is the list's own count, unknown while read.
 */
function useHiddenRows(
  projectId: string,
  search: CasesSearch,
  view: View,
  display: ListDisplay,
  { shown, go }: { shown: number | undefined; go: (next: CasesSearch) => void },
): { hidesRows: number; beyond: Beyond | undefined } {
  const ofView = viewInput(projectId, search, view.search, display);
  const viewCount = useListCount("list-cases", ofView);
  const allDisplay = useListDisplay(projectId, all).display;
  const everywhere = searchEverywhere(search, view.search);
  const outside = hiddenCount(
    useListCount("list-cases", outsideInput(projectId, search, view.search, allDisplay.finished), {
      enabled: shown !== undefined,
    }),
    ofView ? viewCount : shown,
  );
  return {
    hidesRows: ofView ? hiddenCount(viewCount, shown) : 0,
    beyond:
      everywhere && outside > 0
        ? {
            count: outside,
            where: view.name,
            onShowAll: () => {
              // All, as it was counted: with the finished cases its display keeps (N13).
              go(everywhere);
              focusFilter();
            },
          }
        : undefined,
  };
}

/** What an empty search says the View's filters leave out: "2 cases outside Active match." */
const outsideWords = ({ count, where }: Beyond) =>
  `${counted(count, "case")} outside ${where} ${noun(count, "matches", "match")}.`;

/** On a phone, the current saved View's acts, first in the list's own "…" (review S9). */
const leadOf = (phone: boolean, { view, items }: ViewMenuOf) =>
  phone && view ? { title: view.name, items } : undefined;

const unlinkedAsOf = ({ as_of: _gone, ...search }: CasesSearch) => search;

/** The instant the list is read at, what it counted, and the way back to now. */
function AsOf({ at, note, onNow }: { at: string; note: string | undefined; onNow: () => void }) {
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-muted px-4 py-2 text-sm max-md:w-full"
    >
      {/* The server's sentence names the instant; until it is read, the instant alone. */}
      <span>{note ?? `As of ${formatInstant(at)}.`}</span>
      <Button variant="link" size="sm" className="h-auto p-0" onClick={onNow}>
        Back to now
      </Button>
    </p>
  );
}

/** The list's count once read, which a list still showing the one before has not. */
const settledTotal = (placeholder: boolean, total: number | null | undefined) =>
  placeholder ? undefined : (total ?? undefined);

/** A first page's count less the rows that have left the list since it was read. */
const countLeft = (total: number | null | undefined, left: number) =>
  typeof total === "number" ? total - left : undefined;
