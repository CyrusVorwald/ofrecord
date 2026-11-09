import { type InboxNoticeKind, inboxNoticeKinds } from "@ofrecord/schemas/lists";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { LOWER_UUID } from "@ofrecord/schemas/uuid";
import { counted, grouped, noun } from "@/lib/format";
import type { Input, Output } from "./api";
import { clockWords, instantOfWall, pinnedZone, wallOf } from "./format";
import { addMonths } from "./when";

// The Inbox (docs/client/inbox.md, The Inbox), as Linear's is beside My issues: what
// happened that involves the reader, one row per case. Pure, so the page, the store, and their
// tests share it.

export type InboxRow = Output<"list-inbox">["items"][number];
export type InboxNotice = InboxRow["main"];
type Params = Partial<Omit<Input<"list-inbox">, "cursor">>;

/** The Inbox's filters, as Filter sets them: a kind of notice, who caused one, a process. */
export interface InboxFilters {
  kind?: InboxNoticeKind;
  from?: string;
  process?: string;
}

/**
 * The Inbox's search: the row chosen to show beside the list from 1280 px, by its group; the
 * filters; and what Display and Show unread only set, each left out at its default.
 */
export interface InboxSearch extends InboxFilters {
  group?: string;
  /** The document open in the pane, beside the row chosen. */
  file?: string;
  /** The Draft the pane's decision opened with, beside the row chosen ("Draft my reason"). */
  draft?: string;
  unread?: true;
  oldest?: true;
  snoozed?: true;
  unread_first?: true;
}

/** A change to the Inbox's search: what it names set, what it names undefined unset. */
export type InboxPatch = { [K in keyof InboxSearch]?: InboxSearch[K] | undefined };

const named = (value: unknown): value is string => typeof value === "string" && value !== "";
const on = (value: unknown) => value === true || value === "true" || value === 1 || value === "1";
/** An inbox group's key, as the contract reads it. */
const GROUP = new RegExp(`^(case|notice|reminders):${LOWER_UUID}$`);

/** Reads the Inbox's search, each part left out when it names nothing it may be. */
export function validateInboxSearch(search: Record<string, unknown>): InboxSearch {
  const { group, kind, from, process } = search;
  return {
    ...(named(group) && GROUP.test(group) ? { group } : {}),
    ...(named(group) && GROUP.test(group) && named(search.file) ? { file: search.file } : {}),
    ...(named(group) && GROUP.test(group) && named(search.draft) ? { draft: search.draft } : {}),
    ...(inboxNoticeKinds.includes(kind as InboxNoticeKind)
      ? { kind: kind as InboxNoticeKind }
      : {}),
    ...(named(from) ? { from } : {}),
    ...(named(process) ? { process } : {}),
    ...(on(search.unread) ? { unread: true as const } : {}),
    ...(on(search.oldest) ? { oldest: true as const } : {}),
    ...(on(search.snoozed) ? { snoozed: true as const } : {}),
    ...(on(search.unread_first) ? { unread_first: true as const } : {}),
  };
}

/** Whether any filter is set. */
export const filtered = (search: InboxPatch) =>
  search.kind !== undefined || search.from !== undefined || search.process !== undefined;

/** The patch that clears every filter `filtered` reads, the rest of the search kept. */
export const noFilters = {
  kind: undefined,
  from: undefined,
  process: undefined,
} satisfies InboxPatch;

/** The read `search` asks for: `list-inbox`'s input, less the row chosen. */
export const inboxParams = (search: InboxSearch) => ({
  ...(search.unread ? { unread_only: true } : {}),
  ...(search.snoozed ? { snoozed: "include" as const } : {}),
  ...(search.kind ? { kinds: [search.kind] } : {}),
  ...(search.from ? { from_actor_id: search.from } : {}),
  ...(search.process ? { process_id: search.process } : {}),
  ...(search.oldest ? { order: "oldest" as const } : {}),
  ...(search.unread_first ? { unread_first: true } : {}),
  limit: 50,
});

/** What makes one list of the Inbox another: what it reads, and its order. */
export const listKeyOf = (search: InboxSearch) =>
  JSON.stringify([
    search.unread,
    search.kind,
    search.from,
    search.process,
    search.oldest,
    search.snoozed,
    search.unread_first,
  ]);

/** A row's notices, the one it shows first. */
export const noticesOf = (row: InboxRow): InboxNotice[] => [row.main, ...row.others];

/**
 * Whether a row the store holds still shows in a list read with `params`: not Done; snoozed only
 * where the list shows snoozed rows; and of the kind and from whom the filters name. Unread only
 * is the list's own (`stableRows`), and only the server can say a row is of a process.
 */
export function inboxKeeps(params: Params, row: InboxRow): boolean {
  if (row.done) return false;
  const snoozed = row.snoozed_until !== null;
  if (params.snoozed === "only" ? !snoozed : params.snoozed !== "include" && snoozed) return false;
  const notices = noticesOf(row);
  if (params.kinds?.length && !notices.some((n) => params.kinds?.includes(n.kind))) return false;
  if (params.from_actor_id && !notices.some((n) => n.actor?.id === params.from_actor_id))
    return false;
  return true;
}

/**
 * The rows in the order asked: newest first by when each last came into the inbox, or oldest
 * first; with `unreadFirst`, those first seen unread lead (`unread` says which).
 */
export function orderInbox(
  rows: InboxRow[],
  search: Pick<InboxSearch, "oldest" | "unread_first">,
  unread: (row: InboxRow) => boolean = (row) => row.unread,
): InboxRow[] {
  const sign = search.oldest ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (search.unread_first && unread(a) !== unread(b)) return unread(a) ? -1 : 1;
    return sign * byCodeUnit(a.moved_to_inbox_at, b.moved_to_inbox_at) || byCodeUnit(a.id, b.id);
  });
}

/**
 * Whether each row was unread when the list first showed it, held for as long as the list is the
 * same one, as Linear's inbox holds it: a row read since keeps its place, and keeps showing with
 * Show unread only on. Pure: `flags` is `seen` itself while no row is new, and `added` the rows
 * first seen now, for the caller to keep once the render commits.
 */
export function snapshotRead(
  rows: InboxRow[],
  seen: ReadonlyMap<string, boolean>,
): { flags: ReadonlyMap<string, boolean>; added: [string, boolean][] } {
  const added: [string, boolean][] = [];
  for (const row of rows) if (!seen.has(row.id)) added.push([row.id, row.unread]);
  return { flags: added.length ? new Map([...seen, ...added]) : seen, added };
}

/** The rows a list shows: with Show unread only, those first seen unread, read since or not. */
export const stableRows = (
  rows: InboxRow[],
  unreadOnly: boolean,
  seen: ReadonlyMap<string, boolean>,
): InboxRow[] => (unreadOnly ? rows.filter((row) => seen.get(row.id) ?? row.unread) : rows);

/** The newest notice of a row, which a read or Done marks through, so one after it stays new. */
export const newestOf = (row: InboxRow): string =>
  noticesOf(row).reduce((a, n) => (n.created_at > a ? n.created_at : a), row.main.created_at);

/**
 * Whether a row is the reader's automatic reminders folded together (wave 7, IW-2; ADR 0012): each
 * repeats an ask My work lists, so they share one row, "6 reminders · 4 still wait on you".
 */
export const isReminders = (row: Pick<InboxRow, "id">) => row.id.startsWith("reminders:");

/**
 * What a folded Reminders row says: how many asks it reminds of, one per assignment, and, once the
 * standings are read, how many still wait on the reader.
 */
export function remindersSummary(row: InboxRow, standings: InboxStandings) {
  const asks = new Map<string, InboxNotice>();
  for (const n of noticesOf(row)) {
    const ask = n.assignment_id ?? n.id;
    if (!asks.has(ask)) asks.set(ask, n);
  }
  const read = [...asks.values()].filter((n) => standings[n.id]);
  const still = read.filter((n) => standings[n.id]?.state === "waiting_on_you").length;
  return { count: asks.size, still: read.length > 0 ? still : undefined };
}

/** The kinds that remind of a case in its own row: a reminder sent by hand, a deadline near, one's own. */
const ownReminders: readonly string[] = ["reminder", "due_soon", "self_reminder"];

/**
 * The folded row's title: "Other reminders" while a case's own row also holds a reminder, so two
 * rows for one case read as deliberate, else "Reminders" (wave 7, daily walkthrough D-13).
 */
export const remindersTitle = (rows: readonly InboxRow[]) =>
  rows.some((row) => row.case && noticesOf(row).some((n) => ownReminders.includes(n.kind)))
    ? "Other reminders"
    : "Reminders";

/**
 * What else came after a mention that leads its row, which the mention outranks (wave 7, daily
 * walkthrough D-6): "and replied" for a later reply, "and commented" for a later comment; none
 * otherwise.
 */
export function alsoSaid(row: Pick<InboxRow, "main" | "others">): string | undefined {
  if (row.main.kind !== "mentioned") return undefined;
  const later = row.others.filter((n) => n.created_at > row.main.created_at);
  const count = (kind: InboxNoticeKind, one: string, many: string) => {
    const n = later.filter((x) => x.kind === kind).length;
    return n === 0 ? [] : [counted(n, one, many)];
  };
  // What came after, counted, not who said it: "and replied" read as the mentioner (review S4).
  const parts = [
    ...count("replied", "reply", "replies"),
    ...count("commented", "comment", "comments"),
  ];
  return parts.length ? `${parts.join(", ")} since` : undefined;
}

/** "6 reminders", and "4 still wait on you" once known. */
export function remindersWords(summary: { count: number; still: number | undefined }) {
  const count = counted(summary.count, "reminder");
  if (summary.still === undefined) return { count, still: undefined };
  const still =
    summary.still === 0
      ? "None still waits on you"
      : `${grouped(summary.still)} still ${noun(summary.still, "waits", "wait")} on you`;
  return { count, still };
}

/** The comment a row is about, which the pane scrolls to and outlines; none for a decision's. */
/** Where an ask a notice told of stands now, by the notice's id, as `list-inbox` reads it with a page. */
export type InboxStandings = Output<"list-inbox-standings">["standings"];

/**
 * The ask a row told of that still waits on the reader, which the pane links to in My work and
 * Done says is still owed (wave 7, OWN-1): clearing a notice never makes the obligation look done,
 * as GitHub's Done leaves a review request owed.
 */
export const owedOf = (row: InboxRow, standings: InboxStandings): InboxNotice | undefined =>
  noticesOf(row).find((n) => standings[n.id]?.state === "waiting_on_you" && n.requirement);

/** The reminders, whose past-tense reason would read as if the ask had moved on. */
const reminding = new Set<InboxNotice["kind"]>(["reminder", "due_soon", "overdue"]);

/**
 * Where an ask stands beside the event the reason names, the words the row adds: "Waiting for
 * Quote to be resubmitted.", "No longer waiting on you."; while it still waits
 * on the reader, nothing, as the reason already says, but after a reminder "Still waiting on you."
 */
export function standingWords(notice: InboxNotice, standings: InboxStandings): string | undefined {
  const standing = standings[notice.id];
  if (!standing) return undefined;
  if (standing.state === "waiting_on_you")
    return reminding.has(notice.kind) ? "Still waiting on you." : undefined;
  return standing.sentence ?? undefined;
}

export const anchorOf = (row: InboxRow): string | undefined => row.main.comment_id ?? undefined;

/** The requirement a row is about: its main notice's, else another's; none for a comment's. */
export const requirementOf = (row: InboxRow): string | undefined =>
  row.main.requirement?.id ?? row.others.find((n) => n.requirement)?.requirement?.id;

/** One snooze choice: how it reads, and when it ends. */
export interface SnoozeOption {
  id: string;
  label: string;
  until: Date;
}

const at = (base: Date, days: number, hours: number) => {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hours, 0, 0, 0);
  return d;
};

/**
 * Linear's snooze choices at `now`, in the reader's time: an hour, three hours, this evening at
 * 18:00 while that is an hour away or more, tomorrow at 9:00, next Monday at 9:00, and a month on
 * at 9:00.
 */
export function snoozeOptions(now: Date, zone: string | null = pinnedZone()): SnoozeOption[] {
  const hour = 3_600_000;
  // Days and hours on the wall clock of the zone times are shown in (review S6).
  const wall = wallOf(now, zone);
  const back = (d: Date) => instantOfWall(d, zone);
  const evening = back(at(wall, 0, 18));
  const monday = back(at(wall, (8 - wall.getUTCDay()) % 7 || 7, 9));
  // A month on, the day held to the month's last, so 31 January gives February (review N7).
  const month = addMonths(wall, 1);
  month.setUTCHours(9, 0, 0, 0);
  return [
    { id: "hour", label: "An hour from now", until: new Date(now.getTime() + hour) },
    { id: "three-hours", label: "In 3 hours", until: new Date(now.getTime() + 3 * hour) },
    ...(evening.getTime() - now.getTime() >= hour
      ? [{ id: "evening", label: "This evening", until: evening }]
      : []),
    { id: "tomorrow", label: "Tomorrow", until: back(at(wall, 1, 9)) },
    { id: "next-week", label: "Next week", until: monday },
    { id: "month", label: "A month from now", until: back(month) },
  ];
}

const snoozeDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
/**
 * When a snooze ends, as its choice shows it: "Mon 12 Oct, 09:00", or the time alone today, in the
 * device's clock the choice was made in, the time in the reader's time format (wave 7, D-14).
 */
export function formatSnooze(until: Date, now: Date = new Date(), zone = pinnedZone()): string {
  const wall = wallOf(until, zone);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const today = day(wall) === day(wallOf(now, zone));
  const time = clockWords(wall.getUTCHours(), wall.getUTCMinutes());
  return today ? time : `${snoozeDay.format(wall).replace(",", "")}, ${time}`;
}

/** How many groups `rows` would add to the unread count were each read (`-`) or unread (`+`). */
export const unreadIn = (rows: InboxRow[]) =>
  rows.filter((row) => row.unread && row.snoozed_until === null && !isReminders(row)).length;

/**
 * The row to go to once the row `id` leaves: the next in the order shown, else the one before it;
 * none when no other is left.
 */
export function nextRow<T extends { id: string }>(shown: T[], ids: ReadonlySet<string>) {
  const at = shown.findIndex((row) => ids.has(row.id));
  if (at === -1) return undefined;
  const left = (row: T) => !ids.has(row.id);
  return shown.slice(at + 1).find(left) ?? shown.slice(0, at).findLast(left);
}
