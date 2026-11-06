import { type InboxNoticeKind, inboxNoticeKinds } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Tip } from "@ofrecord/ui/components/tip";
import { Toggle } from "@ofrecord/ui/components/toggle";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { EllipsisIcon, MailOpenIcon } from "lucide-react";
import { KeyHint } from "@/components/key-hint";
import {
  DisplayMenu,
  FilterChips,
  FilterMenu,
  filterActions,
  headerIcon,
  headerToggle,
  type ListFilter,
  useProcessValues,
} from "@/components/list-tools";
import { PageHeader } from "@/components/shell/page-header";
import { type ActionKey, useActions } from "@/lib/actions";
import {
  filtered,
  type InboxFilters,
  type InboxPatch,
  type InboxRow,
  type InboxSearch,
  noticesOf,
} from "@/lib/inbox";
import { byName } from "@/lib/order";
import { inboxCount, type Project } from "@/lib/tables";
import { inboxTitle } from "@/lib/title";

/** Each kind of notice as Filter names it, Linear's notification types in the product's words. */
const kindWords: Record<InboxNoticeKind, string> = {
  assigned: "Waiting on you",
  reassigned: "Reassigned to you",
  returned: "Returned to you",
  overdue: "Overdue",
  reminder: "Reminders",
  due_soon: "Due soon",
  mentioned: "Mentions",
  replied: "Replies",
  commented: "Comments",
  decided: "Decisions",
  job_failed: "Failures",
  export_ready: "Exports",
  import_done: "Imports",
  checks_ceiling_raised: "Check ceiling",
  view_matched: "Subscribed views",
  no_one_able: "No one can act",
  self_reminder: "Your reminders",
  delegated: "Covering for someone",
  delegation_ended: "Back from away",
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
  const processes = useProcessValues(projects.filter((p) => inRows.has(p.id)));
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
              .sort((a, b) => byName(a.label, b.label)),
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
 * as read, Done for every read notice, Notification settings); on the right Show unread only, Filter (f),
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
  const unread = useQuery(inboxCount).data;
  return (
    <PageHeader
      crumbs={[{ label: "Inbox" }]}
      title={inboxTitle(unread)}
      palette="xl:hidden"
      actions={
        <div className="flex min-w-0 items-center gap-1">
          <FilterChips filters={filters} chosenOf={chosenOf} set={set} filterId={FILTER} />
          <Tip label={search.unread ? "Show all notices" : "Show unread only"}>
            <Toggle
              aria-label="Show unread only"
              pressed={!!search.unread}
              onPressedChange={() => toggle("unread")}
              // Below 360 px (400% zoom) it is in the "…" menu, so the header keeps "Inbox" (SHE-X4).
              className={cn(headerToggle, "max-[22.5rem]:hidden")}
            >
              <MailOpenIcon aria-hidden />
            </Toggle>
          </Tip>
          <FilterMenu
            id={FILTER}
            filters={filters}
            chosenOf={chosenOf}
            set={set}
            clear={() => go({ kind: undefined, from: undefined, process: undefined })}
            any={filtered(search)}
          />
          <DisplayMenu
            label={`Display options, ${order} first`}
            orders={[
              { value: "newest", label: "Newest" },
              { value: "oldest", label: "Oldest" },
            ]}
            order={order}
            onOrder={(next) => go({ oldest: next === "oldest" ? true : undefined })}
            options={[
              {
                label: "Show snoozed",
                checked: !!search.snoozed,
                onToggle: () => toggle("snoozed"),
              },
              {
                label: "Show unread first",
                checked: !!search.unread_first,
                onToggle: () => toggle("unread_first"),
              },
            ]}
          />
        </div>
      }
    >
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
          <DropdownMenuGroup className="min-[22.5rem]:hidden">
            <DropdownMenuCheckboxItem
              checked={!!search.unread}
              onCheckedChange={() => toggle("unread")}
            >
              Show unread only
            </DropdownMenuCheckboxItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator className="min-[22.5rem]:hidden" />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={onAllRead}>
              Mark all as read
              <DropdownMenuShortcut className="pl-4 tracking-normal max-md:hidden">
                <KeyHint bound={menuKeys.allRead} />
              </DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onReadDone}>
              Done for every read notice
              <DropdownMenuShortcut className="pl-4 tracking-normal max-md:hidden">
                <KeyHint bound={menuKeys.readDone} />
              </DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem render={<Link to="/settings/notifications" />}>
              Notification settings
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </PageHeader>
  );
}
