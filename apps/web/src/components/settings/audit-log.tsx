import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import { useInfiniteQuery, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage, Pending } from "@/components/error-message";
import { ListGroup, ListRow } from "@/components/list-rows";
import { FilterChips, FilterMenu, type ListFilter } from "@/components/list-tools";
import { SearchField } from "@/components/search-field";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import {
  type AuditSearch,
  type AuditWindow,
  auditFilter,
  auditKindNames,
  auditWindows,
  channelText,
  narrowed,
  onWhat,
  whoActed,
} from "@/lib/audit-log";
import { useDownload } from "@/lib/files";
import { formatAgo, formatInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { auditEventList, exportList, memberList, useActorNames } from "@/lib/tables";
import { say } from "@/lib/toasts";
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
/** The table's columns from 768 px: when, who, what, and how. */
const columns = "md:flex md:flex-row md:flex-nowrap md:items-baseline md:gap-3";
const col = {
  when: "md:w-24 md:shrink-0",
  who: "md:w-32 md:shrink-0 md:truncate",
  what: "max-md:order-last max-md:basis-full md:min-w-0 md:flex-1",
  on: "max-md:hidden md:w-28 md:shrink-0 md:truncate",
  how: "max-md:ml-auto md:w-20 md:shrink-0 md:text-right",
};

/** Now to the minute, so a window's start stays one key while the page shows. */
const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

/**
 * The organization's audit log (wave 7, SA-3; docs/client-architecture.md, Settings), as GitHub's,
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
  const [minute] = useState(thisMinute);
  const filter = auditFilter(search, new Date(minute));
  const query = useInfiniteQuery(auditEventList({ ...filter, direction: "desc", limit: 50 }));
  const events = query.data?.pages.flatMap((p) => p.items) ?? [];
  const offline = useOfflineReason();
  const mayExport = mayRun(session, "export-audit-log");
  const exportCsv = useExportCsv(filter);
  useSectionAction("Audit log", mayExport, () => void exportCsv.start());
  const [open, setOpen] = useState<string>();
  const toggle = (id: string) => setOpen((was) => (was === id ? undefined : id));
  const { itemProps } = useListNavigation(
    events.map((e) => e.id),
    (id) => toggle(id),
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
              pending={exportCsv.pending}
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
      <p className="text-sm text-muted-foreground">
        Who did what across the organization, newest first. Reading it is recorded too.
      </p>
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
      {!query.data ? (
        <Pending error={query.error} what="audit log" />
      ) : events.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {narrowed(search) ? "No events match. " : "Nothing is recorded yet."}
          {narrowed(search) && (
            <Button variant="link" className="h-auto p-0" onClick={clear}>
              Clear search and filters
            </Button>
          )}
        </p>
      ) : (
        <div className="flex flex-col">
          <div aria-hidden className={`hidden pb-1 text-xs text-muted-foreground ${columns}`}>
            <span className={col.when}>When</span>
            <span className={col.who}>Who</span>
            <span className={col.what}>What</span>
            <span className={col.on}>On what</span>
            <span className={col.how}>How</span>
          </div>
          <ListGroup name="Audit events" layout="plain">
            {events.map((e) => (
              <EventRow
                key={e.id}
                event={e}
                who={whoActed(e.actor_id, nameOf)}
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
  open,
  onToggle,
  item,
}: {
  event: Event;
  who: string;
  open: boolean;
  onToggle: () => void;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const own = event.affected_actor_id !== null && event.affected_actor_id === event.actor_id;
  const on = onWhat(event.subject_kind, event.subject_id);
  return (
    <li className="flex flex-col">
      <ListRow
        layout="plain"
        id={rowId(event.id)}
        {...item}
        role="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5 ${columns}`}
      >
        <span className={`text-sm text-muted-foreground tabular-nums ${col.when}`}>
          <time dateTime={event.occurred_at} title={formatInstant(event.occurred_at)}>
            {formatAgo(event.occurred_at)}
          </time>
        </span>
        <span className={`text-sm font-medium ${col.who}`}>{who}</span>
        <span className={`text-sm text-pretty ${col.what}`}>
          {event.text}
          {own && (
            <Badge variant="outline" className="ml-2 font-normal">
              Own item
            </Badge>
          )}
        </span>
        <span className={`text-sm text-muted-foreground ${col.on}`}>{on?.label}</span>
        <span className={`text-sm text-muted-foreground ${col.how}`}>
          {channelText(event.channel)}
        </span>
      </ListRow>
      {open && (
        <dl className="mb-2 flex flex-col gap-1 rounded-md bg-muted px-3 py-2 text-xs">
          {[
            ["When", formatInstant(event.occurred_at)],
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
                className={`min-w-0 break-all ${term === "When" ? "" : "font-mono whitespace-pre-wrap"}`}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {open && on?.to && (
        <Link to={on.to} className="mb-2 w-fit text-xs underline underline-offset-4">
          Open the {on.label.toLowerCase()} in settings
        </Link>
      )}
    </li>
  );
}

/**
 * Export CSV in one press (admin walkthrough 9.3), as Customer.io's and Klaviyo's export: the
 * export is recorded either way and the reader asked for it, so nothing asks again (interaction
 * standard EF-1, FB-4). Its button says Sending until the server has it, as an outside effect's
 * does (FB-2); the toast says it downloads here when ready, and it does while the page stays open,
 * read from the exports list as the Exports page reads it; the email's link still comes.
 */
function useExportCsv(filter: ReturnType<typeof auditFilter>) {
  const write = useWrite("export-audit-log", { invalidates: [keys.lists("exports")] });
  const download = useWrite("download-export", { invalidates: [] });
  const save = useDownload();
  const [waiting, setWaiting] = useState<string>();
  const exports = useQuery({ ...exportList, enabled: waiting !== undefined });
  const ready = exports.data?.items.find((e) => e.id === waiting && e.status === "ready");
  useEffect(() => {
    if (!ready) return;
    setWaiting(undefined);
    // The one way the app saves a signed link's file (`useDownload`, lib/files.ts), which checks
    // the link is one the app may open; the link is the download's own write, recorded.
    save.mutate(() => download.mutateAsync({ export_id: ready.id }));
  }, [ready, save.mutate, download.mutateAsync]);
  const start = () => {
    // One export at a time: a second press, or the key, while one is out or awaited does nothing.
    if (write.isPending || waiting !== undefined) return;
    return write
      .mutateAsync(filter)
      .then(({ count, export_id }) => {
        setWaiting(export_id);
        say(
          `Building the audit log export of ${count.toLocaleString("en-US")} ${count === 1 ? "event" : "events"}, a ZIP with the CSV. It downloads here when ready, and you are emailed a link.`,
        );
      })
      .catch(() => {});
  };
  return { start, pending: write.isPending, error: write.error ?? download.error ?? save.error };
}
