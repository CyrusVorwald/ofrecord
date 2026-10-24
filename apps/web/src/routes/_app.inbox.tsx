import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { RouteLoadError } from "@/components/error-message";
import { InboxView } from "@/components/inbox/inbox-view";
import { PageLoading } from "@/components/page-loading";
import { PageHeader } from "@/components/shell/page-header";
import { useSame } from "@/hooks/use-same";
import { caseOptions } from "@/lib/case";
import { useHiddenByFilters } from "@/lib/hidden";
import { filtered, type InboxSearch, inboxParams, validateInboxSearch } from "@/lib/inbox";
import { StandingsContext, useInboxStandings } from "@/lib/inbox-standings";
import { useStoredRows } from "@/lib/replica";
import { inboxGroups } from "@/lib/tables";

/**
 * The Inbox: what happened that involves the reader, one row per case, as Linear's Inbox is beside
 * My issues; the first page after sign-in. From 1280 px the row chosen shows beside the list.
 */
export const Route = createFileRoute("/_app/inbox")({
  validateSearch: validateInboxSearch,
  loaderDeps: ({ search: { group: _group, file: _file, draft: _draft, ...list } }) => list,
  loader: async ({ context: { queryClient }, deps, location }) => {
    const read = await queryClient.ensureInfiniteQueryData(
      inboxGroups.infiniteListOptions(inboxParams(deps)),
    );
    // The case of the row chosen is read beside the list, once the row is known.
    const group = (location.search as { group?: string }).group;
    const row = read.pages.flatMap((page) => page.items).find((r) => r.id === group);
    if (row?.case) void queryClient.prefetchQuery(caseOptions(row.case.project_id, row.case.id));
    return null;
  },
  pendingComponent: () => (
    <>
      <PageHeader crumbs={[{ label: "Inbox" }]} />
      <PageLoading />
    </>
  ),
  errorComponent: ({ error }) => (
    <>
      <PageHeader crumbs={[{ label: "Inbox" }]} />
      <RouteLoadError what="Your inbox" error={error} />
    </>
  ),
  component: InboxPage,
});

/** The Inbox's list without its filters. */
const unfiltered = ({ kind: _k, from: _f, process: _p, ...rest }: InboxSearch): InboxSearch => rest;

function InboxPage() {
  const search = Route.useSearch();
  const { group: _group, file: _file, draft: _draft, ...list } = search;
  const params = useSame(inboxParams(list));
  const read = useSuspenseInfiniteQuery(inboxGroups.infiniteListOptions(params));
  // The store keeps each row current and brings a new group in as its notice arrives.
  const { rows, hidden } = useStoredRows(
    "inbox",
    useMemo(() => read.data.pages.flatMap((page) => page.items), [read.data]),
    { params, scope: "inbox" },
  );
  const total = read.data.pages[0]?.total;
  // The rows the filters leave out, Show unread only kept (Linear's "hidden by filters").
  const hiddenByFilters = useHiddenByFilters(
    "list-inbox",
    filtered(list) ? inboxParams(unfiltered(list)) : undefined,
    typeof total === "number" ? total - hidden : undefined,
  );
  const standings = useInboxStandings(rows);
  return (
    <StandingsContext value={standings}>
      <h1 className="sr-only">Inbox</h1>
      <InboxView rows={rows} search={search} more={read} hiddenByFilters={hiddenByFilters} />
    </StandingsContext>
  );
}
