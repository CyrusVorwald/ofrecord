import { channelName } from "@ofrecord/schemas/channel-words";
import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage, Pending } from "@/components/error-message";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { FilterChips, FilterMenu, type ListFilter } from "@/components/list-tools";
import { SearchField } from "@/components/search-field";
import { ShowMore } from "@/components/show-more";
import { textLink } from "@/components/tab-link";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import {
  type AuditSearch,
  type AuditWindow,
  auditFilter,
  auditKindNames,
  auditWindows,
  narrowed,
  onWhat,
  whoActed,
} from "@/lib/audit-log";
import { counted, formatAgo, formatInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { watchExport } from "@/lib/package-toast";
import { useHeld } from "@/lib/pending";
import { mayRun, useSession } from "@/lib/session";
import { oauthClientList } from "@/lib/settings";
import { auditEventList, memberList, projectList, useActorNames } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { AuditViews } from "./audit-views";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

type Event = Output<"list-audit-events">["items"][number];
type FilterKey = "actor" | "kind" | "time" | "own";

const FILTER_ID = "audit-filter";
const rowId = (id: string) => `audit-${id}`;
/**
 * The table's columns from 768 px: when, who, what, and how, the row's own, then on what, a link
 * of its own beside the row; on a phone on what is the row's last line.
 */
const columns = "md:flex md:flex-row md:flex-nowrap md:items-baseline md:gap-3";
const col = {
  when: "md:w-24 md:shrink-0",
  who: "md:w-32 md:shrink-0 md:truncate",
  what: "max-md:order-last max-md:basis-full md:min-w-0 md:flex-1",
  // On a phone How takes what is left of the first line beside When and Who, cut short: a zero
  // basis (`flex-1`) never wraps it to a line of its own, where a capped width would.
  how: "truncate text-right max-md:min-w-0 max-md:flex-1 md:w-20 md:shrink-0",
  on: "max-md:px-3 max-md:pb-2 md:w-32 md:shrink-0 md:truncate md:pr-3",
};

/** Now to the minute, so a window's start stays one key while the page shows. */
const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

/**
 * The organization's audit log (wave 7, SA-3; docs/client/settings.md, Settings), as GitHub's,
 * Ramp's, and Klaviyo's read: newest first, each row when, who, what in a sentence, and how it
 * came, searchable by words and filtered by person, kind, time, and "Acted on their own item",
 * all in the address. Enter opens a row's every field. Export CSV is one press: the server builds
 * it, it downloads here when ready, and the reader is emailed a link.
 */
export function AuditLogPage() {
  const session = useSession();
  const search = useSearch({ strict: false }) as AuditSearch;
  const navigate = useNavigate();
  const nameOf = useActorNames();
  const members = useSuspenseQuery(memberList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  // Newest first, so a channel a client was allowed on twice takes its newest name, as the server's.
  const clients = useSuspenseQuery(oauthClientList).data.items;
  const slugOf = (id: string) => projects.find((p) => p.id === id)?.slug;
  const [minute] = useState(thisMinute);
  const filter = auditFilter(search, new Date(minute));
  const query = useInfiniteQuery(auditEventList({ ...filter, direction: "desc", limit: 50 }));
  const events = query.data?.pages.flatMap((p) => p.items) ?? [];
  const held = useHeld(query.data);
  const offline = useOfflineReason();
  const mayExport = mayRun(session, "export-audit-log");
  const exportCsv = useExportCsv(filter);
  useSectionAction("Audit log", mayExport, () => void exportCsv.start());
  const [open, setOpen] = useState<string>();
  const toggle = (id: string) => setOpen((was) => (was === id ? undefined : id));
  // Enter on a row is its disclosure's own, as a press is (`CollapsibleTrigger`).
  const { itemProps } = useListNavigation(
    events.map((e) => e.id),
    undefined,
    false,
    { primary: true },
  );
  const setSearch = (
    next: Partial<Record<keyof AuditSearch, string | true | undefined>>,
    replace = false,
  ) =>
    void navigate({
      to: ".",
      search: (was: AuditSearch) =>
        Object.fromEntries(Object.entries({ ...was, ...next }).filter(([, v]) => v !== undefined)),
      replace,
    } as Parameters<typeof navigate>[0]);
  const filters: ListFilter<FilterKey>[] = [
    {
      key: "actor",
      name: "Person",
      values: members.map((m) => ({ value: m.actor_id, label: m.display_name })),
    },
    {
      key: "kind",
      name: "Kind",
      values: Object.entries(auditKindNames).map(([value, label]) => ({ value, label })),
    },
    {
      key: "time",
      name: "Time",
      values: Object.entries(auditWindows).map(([value, label]) => ({ value, label })),
    },
    { key: "own", name: "Own item", values: [{ value: "true", label: "Acted on their own item" }] },
  ];
  const chosenOf = (key: FilterKey) =>
    key === "own" ? (search.own ? "true" : undefined) : search[key];
  const set = (key: FilterKey, value: string | undefined) =>
    setSearch({ [key]: key === "own" ? (value ? true : undefined) : (value as AuditWindow) });
  const clear = () =>
    setSearch({ q: undefined, actor: undefined, kind: undefined, time: undefined, own: undefined });

  return (
    <SettingsLayout
      section="Audit log"
      actions={
        mayExport && (
          <>
            <CommandButton
              variant="ghost"
              touch
              write={{ isPending: exportCsv.pending }}
              aria-describedby={offline}
              aria-keyshortcuts={SECTION_ACTION_KEY.aria}
              onClick={() => void exportCsv.start()}
            >
              <DownloadIcon aria-hidden />
              <span className="max-md:sr-only">Export CSV</span>
            </CommandButton>
            {exportCsv.error && <ErrorMessage error={exportCsv.error} />}
          </>
        )
      }
    >
      <AuditViews
        search={search}
        open={(definition, view, replace = false) =>
          navigate({
            to: ".",
            search: { ...definition, ...(view ? { view } : {}) },
            replace,
          } as Parameters<typeof navigate>[0])
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          label="Search the audit log"
          value={search.q}
          onChange={(q, replace) => setSearch({ q }, replace)}
        />
        <FilterMenu
          id={FILTER_ID}
          filters={filters}
          chosenOf={chosenOf}
          set={set}
          clear={clear}
          any={Boolean(search.actor || search.kind || search.time || search.own)}
        />
        <FilterChips filters={filters} chosenOf={chosenOf} set={set} filterId={FILTER_ID} />
      </div>
      {!held ? (
        <Pending error={query.error} what="audit log" lines={6} />
      ) : events.length === 0 ? (
        <NotHere
          level={2}
          title={narrowed(search) ? "No events match" : "Nothing is recorded yet"}
          action={
            narrowed(search) && (
              <Button variant="outline" touch onClick={clear}>
                Clear search and filters
              </Button>
            )
          }
        />
      ) : (
        <div className="flex flex-col">
          <div aria-hidden className={`hidden pb-1 text-xs text-muted-foreground ${columns}`}>
            <span className={`flex flex-1 gap-3 px-3 ${columns}`}>
              <span className={col.when}>When</span>
              <span className={col.who}>Who</span>
              <span className={col.what}>What</span>
              <span className={col.how}>How</span>
            </span>
            <span className={col.on}>On what</span>
          </div>
          <ListGroup name="Audit events" layout="plain">
            {events.map((e) => (
              <EventRow
                key={e.id}
                event={e}
                who={whoActed(e.actor_id, nameOf)}
                how={channelName(
                  e.channel,
                  clients.find((c) => c.channel === e.channel)?.name ?? null,
                )}
                on={onWhat(e, slugOf, session.actor.id)}
                open={open === e.id}
                onToggle={() => toggle(e.id)}
                item={itemProps(e.id)}
              />
            ))}
          </ListGroup>
          <ShowMore pages={query} />
        </div>
      )}
    </SettingsLayout>
  );
}

/** One event: when, who, the sentence with "Own item" where it is one, and how it came. */
function EventRow({
  event,
  who,
  how,
  on,
  open,
  onToggle,
  item,
}: {
  event: Event;
  who: string;
  /** How it came: the channel's name, a connected client by its name on the Organization's list. */
  how: string;
  /** What it is about, a link where that is shown (final review SA-3). */
  on: ReturnType<typeof onWhat>;
  open: boolean;
  onToggle: () => void;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const own = event.affected_actor_id !== null && event.affected_actor_id === event.actor_id;
  return (
    <Collapsible open={open} onOpenChange={onToggle} render={<li className="flex flex-col" />}>
      <div className={`flex flex-col ${columns}`}>
        <CollapsibleTrigger
          nativeButton={false}
          render={
            <ListRow
              layout="plain"
              id={rowId(event.id)}
              {...item}
              className={`flex-row flex-wrap items-baseline gap-x-2 md:min-w-0 md:flex-1 md:items-center ${rowStandard.one} ${columns}`}
            />
          }
        >
          <span className={`tabular-nums ${rowStandard.meta} ${col.when}`}>
            <time dateTime={event.occurred_at} title={formatInstant(event.occurred_at)}>
              {formatAgo(event.occurred_at)}
            </time>
          </span>
          <span data-row-title className={`${rowStandard.title} ${col.who}`}>
            {who}
          </span>
          <span className={`text-base text-pretty md:text-row md:leading-4 ${col.what}`}>
            {event.text}
            {own && (
              // Within the line, so the mark makes no row taller (VS-1).
              <Badge
                variant="outline"
                className="ml-2 h-4 py-0 align-baseline leading-4 font-normal"
              >
                Own item
              </Badge>
            )}
          </span>
          <span className={`${rowStandard.meta} ${col.how}`} title={how}>
            {how}
          </span>
        </CollapsibleTrigger>
        {/* Beside the row's button, never in it, so the link is its own press (SA-3). */}
        <span className={`${rowStandard.meta} ${col.on}`}>
          {on?.to ? (
            <Link to={on.to} className={textLink}>
              {on.label}
            </Link>
          ) : (
            on?.label
          )}
        </span>
      </div>
      <CollapsibleContent
        render={<dl className="mb-2 flex flex-col gap-1 rounded-md bg-muted px-3 py-2 text-xs" />}
      >
        {[
          ["When", formatInstant(event.occurred_at)],
          // The whole name, for a reader with no title to hover.
          ["How", how],
          ["Kind", event.kind],
          ...(event.subject_kind
            ? [["On", `${event.subject_kind} ${event.subject_id ?? ""}`]]
            : []),
          ["Event", event.id],
          ["Detail", JSON.stringify(event.detail, null, 2)],
        ].map(([term, value]) => (
          <div key={term} className="flex gap-4">
            <dt className="w-12 shrink-0 text-muted-foreground">{term}</dt>
            <dd
              className={`min-w-0 break-all ${term === "When" || term === "How" ? "" : "font-mono whitespace-pre-wrap"}`}
            >
              {value}
            </dd>
          </div>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Export CSV in one press (admin walkthrough 9.3), as Customer.io's and Klaviyo's export: the
 * export is recorded either way and the reader asked for it, so nothing asks again (interaction
 * standard EF-1, FB-4). Its button says Sending until the server has it, as an outside effect's
 * does (FB-2); then the export is followed in a toast with Download once ready, as every export
 * the app waits on is (`watchExport`; final review I6), since a browser refuses a download long
 * after the press; the email's link still comes.
 */
function useExportCsv(filter: ReturnType<typeof auditFilter>) {
  const queryClient = useQueryClient();
  const write = useWrite("export-audit-log", { invalidates: [keys.lists("exports")] });
  const start = () => {
    // One export at a time: a second press, or the key, while one is on its way does nothing.
    if (write.isPending) return;
    return write
      .mutateAsync(filter)
      .then(({ count, export_id }) =>
        watchExport(
          queryClient,
          export_id,
          `Building the audit log export of ${counted(count, "event")}, a ZIP with the CSV. You are emailed a link too.`,
        ),
      )
      .catch(() => {});
  };
  return { start, pending: write.isPending, error: write.error };
}
