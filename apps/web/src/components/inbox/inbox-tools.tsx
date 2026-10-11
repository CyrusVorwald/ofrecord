import { type InboxNoticeKind, inboxNoticeKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { SidebarTrigger } from "@ofrecord/ui/components/sidebar";
import { Tip } from "@ofrecord/ui/components/tip";
import { useQueries } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { EllipsisIcon, MailOpenIcon, SlidersHorizontalIcon } from "lucide-react";
import { KeyHint } from "@/components/key-hint";
import {
  FilterChips,
  FilterMenu,
  filterActions,
  headerIcon,
  type ListFilter,
} from "@/components/list-tools";
import { PaletteButton } from "@/components/shell/command-palette";
import { type ActionKey, useActions } from "@/lib/actions";
import {
  filtered,
  type InboxFilters,
  type InboxPatch,
  type InboxRow,
  type InboxSearch,
  noticesOf,
} from "@/lib/inbox";
import { type Project, processList } from "@/lib/tables";

/** Each kind of notice as Filter names it, Linear's notification types in the product's words. */
const kindWords: Record<InboxNoticeKind, string> = {
  assigned: "Waiting on you",
  reassigned: "Reassigned to you",
  returned: "Returned to you",
  overdue: "Overdue",
  mentioned: "Mentions",
  replied: "Replies",
  commented: "Comments",
  decided: "Decisions",
  job_failed: "Failures",
  checks_ceiling_raised: "Check ceiling",
};

const FILTER = "inbox-filter";
type Filter = ListFilter<keyof InboxFilters>;

/**
 * The filters the Inbox offers: the kind of notice; who caused one, by the people its rows name;
 * and the process, from the processes of the Projects its rows are in.
 */
function useFilters(rows: InboxRow[], projects: Project[]): Filter[] {
  const people = new Map<string, string>();
  for (const notice of rows.flatMap(noticesOf))
    if (notice.actor && notice.actor.kind !== "system")
      people.set(notice.actor.id, notice.actor.name);
  const inRows = new Set(rows.flatMap((row) => (row.case ? [row.case.project_id] : [])));
  const processes = useQueries({
    queries: projects.filter((p) => inRows.has(p.id)).map((p) => processList(p.id)),
    combine: (results) =>
      results.flatMap((r) => r.data?.items ?? []).map((p) => ({ value: p.id, label: p.name })),
  });
  return [
    {
      key: "kind",
      name: "Kind",
      values: inboxNoticeKinds.map((kind) => ({ value: kind, label: kindWords[kind] })),
    },
    ...(people.size
      ? [
          {
            key: "from" as const,
            name: "From",
            values: [...people]
              .map(([value, label]) => ({ value, label }))
              .sort((a, b) => a.label.localeCompare(b.label)),
          },
        ]
      : []),
    ...(processes.length ? [{ key: "process" as const, name: "Process", values: processes }] : []),
  ];
}

/** The keys the "…" menu shows beside what they do. */
export interface InboxMenuKeys {
  allRead: ActionKey;
  readDone: ActionKey;
}

/**
 * The Inbox's list header, as Linear's: the sidebar's control, "Inbox", and its "…" menu (Mark all
 * as read, Done for all read, Notification settings); on the right Show unread only, Filter (f),
 * whose choices set the kind, who caused it, and the process, each then a chip that clears it,
 * and Display, whose choices order the rows newest or oldest first, show snoozed rows, and put
 * unread rows first. Each choice is a new address, so Back undoes it, and in the palette too.
 */
export function InboxHeader({
  rows,
  projects,
  search,
  go,
  onAllRead,
  onReadDone,
  menuKeys,
}: {
  rows: InboxRow[];
  projects: Project[];
  search: InboxSearch;
  go: (patch: InboxPatch) => void;
  onAllRead: () => void;
  onReadDone: () => void;
  menuKeys: InboxMenuKeys;
}) {
  const filters = useFilters(rows, projects);
  const set = (key: keyof InboxFilters, value: string | undefined) => go({ [key]: value });
  const chosenOf = (key: keyof InboxFilters) => search[key];
  const toggle = (key: "unread" | "snoozed" | "unread_first") =>
    go({ [key]: search[key] ? undefined : true });
  const order = search.oldest ? "oldest" : "newest";
  useActions(
    filterActions(filters, chosenOf, set, FILTER, [
      {
        id: "inbox-unread-only",
        label: search.unread ? "Show all notices" : "Show unread only",
        run: () => toggle("unread"),
      },
      {
        id: "order-newest",
        label: "Order: Newest",
        current: order === "newest",
        keywords: ["sort", "display"],
        run: () => go({ oldest: undefined }),
      },
      {
        id: "order-oldest",
        label: "Order: Oldest",
        current: order === "oldest",
        keywords: ["sort", "display"],
        run: () => go({ oldest: true }),
      },
    ]),
  );
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
      <SidebarTrigger aria-label="Toggle sidebar" touch />
      <p className="px-1 text-sm font-medium">Inbox</p>
      <DropdownMenu>
        <Tip label="Inbox actions">
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                touch
                aria-label="Inbox actions"
                className={headerIcon}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent className="min-w-60">
          <DropdownMenuGroup>
            <DropdownMenuItem className="max-md:min-h-11" onClick={onAllRead}>
              Mark all as read
              <KeyHint bound={menuKeys.allRead} className="ml-auto pl-4 max-md:hidden" />
            </DropdownMenuItem>
            <DropdownMenuItem className="max-md:min-h-11" onClick={onReadDone}>
              Done for all read
              <KeyHint bound={menuKeys.readDone} className="ml-auto pl-4 max-md:hidden" />
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              className="max-md:min-h-11"
              render={<Link to="/settings/notifications" />}
            >
              Notification settings
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <FilterChips filters={filters} chosenOf={chosenOf} set={set} filterId={FILTER} />
        <Tip label={search.unread ? "Show all notices" : "Show unread only"}>
          <Button
            variant="ghost"
            size="icon-sm"
            touch
            aria-label="Show unread only"
            aria-pressed={!!search.unread}
            onClick={() => toggle("unread")}
            className={headerIcon}
          >
            <MailOpenIcon aria-hidden />
          </Button>
        </Tip>
        <FilterMenu
          id={FILTER}
          filters={filters}
          chosenOf={chosenOf}
          set={set}
          clear={() => go({ kind: undefined, from: undefined, process: undefined })}
          any={filtered(search)}
        />
        <DropdownMenu>
          <Tip label="Display options">
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  touch
                  aria-label={`Display options, ${order} first`}
                  className={headerIcon}
                />
              }
            >
              <SlidersHorizontalIcon aria-hidden />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuRadioGroup
              value={order}
              onValueChange={(next: string) => go({ oldest: next === "oldest" ? true : undefined })}
            >
              <DropdownMenuLabel>Ordering</DropdownMenuLabel>
              <DropdownMenuRadioItem value="newest" className="max-md:min-h-11">
                Newest
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="oldest" className="max-md:min-h-11">
                Oldest
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuCheckboxItem
                checked={!!search.snoozed}
                onCheckedChange={() => toggle("snoozed")}
                className="max-md:min-h-11"
              >
                Show snoozed
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={!!search.unread_first}
                onCheckedChange={() => toggle("unread_first")}
                className="max-md:min-h-11"
              >
                Show unread first
              </DropdownMenuCheckboxItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <PaletteButton className="xl:hidden" />
      </div>
    </header>
  );
}
