import type { ViewRow } from "@ofrecord/schemas";
import { allOf, type QueryFilter } from "@ofrecord/schemas/query";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { ScrollStrip } from "@ofrecord/ui/components/scroll-strip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { queryOptions, useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { CaseRow } from "@/components/cases/case-row";
import { ErrorMessage, Pending } from "@/components/error-message";
import { textLink } from "@/components/tab-link";
import { bind, useActions } from "@/lib/actions";
import { apiFetch } from "@/lib/api";
import {
  type CasesSearch,
  listDefaults,
  listInput,
  searchOf,
  treeOf,
  viewDisplay,
  withTree,
} from "@/lib/case-list";
import { keys, readFreshness } from "@/lib/keys";
import { useCaseFields } from "@/lib/query-fields";
import { useStoredRows } from "@/lib/replica";
import { mayShareViews, useSession } from "@/lib/session";
import { cases, recordCases } from "@/lib/tables";

/** The Project the tabs are in, as a page knows it. */
type InProject = { id: string; slug: string };

import { useHeld } from "@/lib/pending";
import { viewList } from "@/lib/views";
import { useWrite } from "@/lib/writes";

/** The page the tabs are on: a Process's, or a Record's (a Party's). */
export type TabPage = { process_id: string } | { record_id: string };

/** The tabs pinned on a page, in their order. */
const viewTabs = (projectId: string, page: TabPage) =>
  queryOptions({
    queryKey: keys.viewTabs(projectId, page),
    staleTime: readFreshness.viewTabs.ms,
    queryFn: ({ signal }) =>
      apiFetch("list-view-tabs", { project_id: projectId, ...page }, { signal }),
  });

/** How many cases a tab shows before its link to the whole list. */
const SHOWN = 10;

/** The page's own cases, every one a tab narrows: a Process's, or those naming a Party. */
const scopeOf = (page: TabPage): QueryFilter =>
  "process_id" in page
    ? { field: "process", op: "any_of", value: [page.process_id] }
    : { field: "party", op: "any_of", value: [page.record_id] };

/** A tab: the page's open cases, or a pinned View's. */
type Tab = { id: string; name: string; search: CasesSearch; row?: ViewRow; tabId?: string };

/**
 * Views pinned as tabs on a Process's or a Party's page (docs/client/lists.md, Views), as
 * Linear pins a saved view as a tab on a team's or project's page: first the page's open cases,
 * then each pinned View's cases of this page, the first ten with a link to the whole list. Keys 1
 * to 9 open a tab, unless `numberKeys` is false. Whoever may share a View pins one, or removes the
 * tab shown.
 */
export function PinnedViews({
  project,
  page,
  label = "Cases",
  builtIn = true,
  numberKeys = true,
}: {
  project: InProject;
  page: TabPage;
  /** The section's name, a Project's where a page has several. */
  label?: string;
  /** Whether the page's open cases lead the tabs; without them, the pinned Views alone, or nothing. */
  builtIn?: boolean;
  /** Whether keys 1 to 9 open a tab: not where another tab list on the page would bind them too. */
  numberKeys?: boolean;
}) {
  const session = useSession();
  const mayPin = mayShareViews(session, project.id);
  const views = useQuery(viewList(project.id)).data?.items ?? [];
  const tabsRead = useQuery(viewTabs(project.id, page));
  const tabs: Tab[] = [
    ...(builtIn ? [{ id: "open", name: "Open cases", search: { final_state: "active" } }] : []),
    ...(tabsRead.data?.items ?? []).flatMap((t) => {
      const row = views.find((v) => v.id === t.view_id);
      return row ? [{ id: row.id, name: row.name, search: searchOf(row), row, tabId: t.id }] : [];
    }),
  ];
  const [shown, setShown] = useState("open");
  const current = tabs.find((t) => t.id === shown) ?? tabs[0];
  const invalidates = [keys.viewTabs(project.id, page)];
  const pin = useWrite("pin-view", { invalidates });
  const unpin = useWrite("unpin-view", { invalidates });
  // Each press forgets the last refusal of either, so the one shown is the latest's.
  const forget = () => {
    pin.reset();
    unpin.reset();
  };
  const failed = pin.error ?? unpin.error;
  useActions(
    (numberKeys ? tabs.slice(0, 9) : []).map((tab, i) => ({
      id: `tab:${tab.id}`,
      label: `Show ${tab.name}`,
      key: bind(String(i + 1)),
      scope: "page" as const,
      kind: "soft" as const,
      run: () => setShown(tab.id),
    })),
  );
  const pinnable = views.filter(
    (v) => v.is_shared && v.target === "cases" && !tabs.some((t) => t.id === v.id),
  );
  if (!current) return null;
  // A tab list, as the Case page's tabs (WAI-ARIA Tabs): the arrow keys move between the tabs and
  // Enter or Space shows one, since a tab's cases are read from the server. Only the panel shown
  // is mounted, so one tab's cases are read at a time.
  return (
    <Tabs
      value={current.id}
      onValueChange={(value: string) => setShown(value)}
      render={<section aria-label={label} />}
      className="gap-2"
    >
      <div className="flex min-w-0 items-center gap-4 border-b">
        <ScrollStrip
          render={
            <TabsList variant="line" aria-label="Case views" className="max-w-full justify-start" />
          }
        >
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              className="max-w-48 shrink-0 pointer-coarse:h-11"
            >
              <span className="truncate">{tab.name}</span>
            </TabsTrigger>
          ))}
        </ScrollStrip>
        {mayPin && (pinnable.length > 0 || current.tabId) && (
          <TabMenu
            pinnable={pinnable}
            current={current}
            onPin={(view) => {
              forget();
              pin.mutate({ project_id: project.id, view_id: view.id, ...page });
            }}
            onUnpin={(tabId) => {
              forget();
              setShown(builtIn ? "open" : "");
              unpin.mutate({ project_id: project.id, view_tab_id: tabId });
            }}
          />
        )}
      </div>
      {/* A refused pin or unpin, said under the tabs, as the case list's Views bar says one. */}
      {failed && <ErrorMessage error={failed} />}
      {tabs.map((tab) => (
        <TabsContent
          key={tab.id}
          value={tab.id}
          className="rounded-md focus-visible:ring-2 focus-visible:ring-ring"
        >
          <TabCases project={project} page={page} tab={tab} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

function TabMenu({
  pinnable,
  current,
  onPin,
  onUnpin,
}: {
  pinnable: ViewRow[];
  current: Tab;
  onPin: (view: ViewRow) => void;
  onUnpin: (tabId: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Tabs"
            touch
            className="ml-auto shrink-0"
          >
            <PlusIcon aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="max-w-72 min-w-56">
        {pinnable.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Pin a view as a tab</DropdownMenuLabel>
            {pinnable.map((view) => (
              <DropdownMenuItem key={view.id} onClick={() => onPin(view)}>
                <span className="truncate">{view.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        )}
        {current.tabId && (
          <>
            {pinnable.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => onUnpin(current.tabId as string)}>
              Remove the tab {current.name}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A tab's cases: its View's filter over the page's cases, in the View's own display. */
function TabCases({ project, page, tab }: { project: InProject; page: TabPage; tab: Tab }) {
  const tree = allOf(
    scopeOf(page),
    ...(treeOf(tab.search) ? [treeOf(tab.search) as QueryFilter] : []),
  );
  const search = withTree({}, tree);
  const display = tab.row
    ? viewDisplay({ id: tab.id, name: tab.name, search: tab.search, row: tab.row })
    : listDefaults;
  const query = useInfiniteQuery(
    cases.infiniteListOptions({ ...listInput(project.id, search, display), limit: SHOWN }),
  );
  const items = query.data?.pages[0]?.items ?? [];
  // An attribute column's values and names, as the list draws them: never an empty "Value:".
  const values = query.data?.pages[0]?.column_values ?? {};
  const columnNames = Object.fromEntries(
    useCaseFields(project.id, true).fields.map((f) => [f.key, f.name]),
  );
  const rows = useStoredRows("case", items).rows;
  const total = query.data?.pages[0]?.total;
  const held = useHeld(query.data);
  const showProcess = new Set(rows.map((r) => r.process_id)).size > 1;
  if (!held) return <Pending error={query.error} what="cases" lines={3} />;
  return (
    <div className="flex flex-col">
      {rows.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">No cases</p>
      ) : (
        <ul aria-label={tab.name} className="-mx-4 flex flex-col divide-y border-b md:-mx-8">
          {rows.map((row) => (
            <li key={row.id} className="flex">
              <CaseRow
                row={row}
                projectSlug={project.slug}
                showProcess={showProcess}
                columns={display.columns}
                values={values[row.id]}
                columnNames={columnNames}
              />
            </li>
          ))}
        </ul>
      )}
      <Link
        to="/projects/$projectSlug/cases"
        params={{ projectSlug: project.slug }}
        search={tab.row ? { view: tab.id, ...search } : search}
        className={`${textLink} self-start pt-2 text-sm`}
      >
        {typeof total === "number" && total > rows.length
          ? `All ${total} in Cases`
          : "Open in Cases"}
      </Link>
    </div>
  );
}

/**
 * The Views pinned on a Party's page in each Project it has cases in, under the Project's name
 * where there are several; nothing where none is pinned, since the page lists its cases already.
 * Where Views are pinned in several Projects, the number keys open no tab: each Project's 1 would
 * collide, and the registry gives a key to the latest that binds it (lib/actions.ts).
 */
export function PartyViews({ recordId }: { recordId: string }) {
  const projects =
    useInfiniteQuery(recordCases.infiniteListOptions({ record_id: recordId, limit: 50 })).data
      ?.pages[0]?.projects ?? [];
  // The same reads each Project's tabs make: how many Projects show a tab list here.
  const pinned = useQueries({
    queries: projects.map((p) => viewTabs(p.id, { record_id: recordId })),
  });
  const showing = pinned.filter((q) => (q.data?.items.length ?? 0) > 0).length;
  return projects.map((p) => (
    <PinnedViews
      key={p.id}
      project={p}
      page={{ record_id: recordId }}
      label={`Views in ${p.name}`}
      builtIn={false}
      numberKeys={showing === 1}
    />
  ));
}

/** Pins a shared View of a Project as a tab on a page, for whoever may share a View; nothing for anyone else. */
export function PinViewMenu({ project, page }: { project: InProject; page: TabPage }) {
  const session = useSession();
  const views = useQuery(viewList(project.id)).data?.items ?? [];
  const pinned = useQuery(viewTabs(project.id, page)).data?.items ?? [];
  const pin = useWrite("pin-view", { invalidates: [keys.viewTabs(project.id, page)] });
  const pinnable = views.filter(
    (v) => v.is_shared && v.target === "cases" && !pinned.some((t) => t.view_id === v.id),
  );
  if (!mayShareViews(session, project.id) || !pinnable.length) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="sm" touch className="text-muted-foreground">
              Pin a view
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="max-w-72 min-w-56">
          {pinnable.map((view) => (
            <DropdownMenuItem
              key={view.id}
              onClick={() => {
                pin.reset();
                pin.mutate({ project_id: project.id, view_id: view.id, ...page });
              }}
            >
              <span className="truncate">{view.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* A refused pin, said under the button. */}
      {pin.error && <ErrorMessage error={pin.error} />}
    </div>
  );
}
