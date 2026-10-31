import { byCodeUnit } from "@ofrecord/schemas/order";
import { DAY_MS } from "./dates.ts";

/**
 * Where a Meeting's transcript comes from when it is a platform's (ADR 0018, sections 2 and 9):
 * what a Teams join link names, where a fetch leaves the Meeting, when a Graph subscription is
 * renewed, and which calendar events are about a Case. Pure: what each reads is its input.
 */

/** Microsoft's clouds as the Teams join link's host tells them apart. */
export type TeamsLinkCloud = "commercial" | "gcc-high" | "dod";

/**
 * The Teams web hosts a join link may be on, per cloud. GCC meetings are on the commercial hosts;
 * GCC High's on `gov.teams.microsoft.us` and DoD's on `dod.teams.microsoft.us`
 * (https://learn.microsoft.com/en-us/graph/deployments).
 */
const teamsHosts = new Map<string, TeamsLinkCloud>([
  ["teams.microsoft.com", "commercial"],
  ["teams.cloud.microsoft", "commercial"],
  ["gov.teams.microsoft.us", "gcc-high"],
  ["dod.teams.microsoft.us", "dod"],
]);

export interface TeamsJoinLink {
  cloud: TeamsLinkCloud;
  /** The Microsoft tenant the meeting belongs to (`Tid`). */
  tenantId: string;
  /** The organizer's Entra object id (`Oid`), whose meetings Graph serves the transcript of. */
  organizerId: string;
  /** The meeting chat's thread, `19:meeting_...@thread.v2`. */
  threadId: string;
  /**
   * The link in one form whatever was pasted (the path and the context, its escapes in capitals),
   * so the same meeting is known however its link was copied.
   */
  joinUrl: string;
  /** The link as pasted, trimmed: Graph finds a meeting by the link as Teams wrote it. */
  pasted: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD = /^19:meeting_[A-Za-z0-9_-]{8,}@thread\.v2$/;

const SHORT_LINK =
  "That is a short Teams link. Paste the full link from the invitation's Join the meeting now, which starts with https://teams.microsoft.com/l/meetup-join/.";

function parsedUrl(text: string): URL | null {
  try {
    return new URL(text.trim());
  } catch {
    return null;
  }
}

/** The `Tid` and `Oid` of a join link's `context`, a JSON object; null when it has neither. */
function contextOf(url: URL): { tenantId: string; organizerId: string } | null {
  let context: unknown;
  try {
    context = JSON.parse(url.searchParams.get("context") ?? "");
  } catch {
    return null;
  }
  if (typeof context !== "object" || context === null) return null;
  const { Tid, Oid } = context as Record<string, unknown>;
  if (typeof Tid !== "string" || typeof Oid !== "string") return null;
  if (!(GUID.test(Tid) && GUID.test(Oid))) return null;
  return { tenantId: Tid.toLowerCase(), organizerId: Oid.toLowerCase() };
}

/** The thread a `/l/meetup-join/<thread>/<n>` path names, decoded once; null when it names none. */
function threadOf(url: URL): string | null {
  const parts = url.pathname.split("/");
  if (parts[1] !== "l" || parts[2] !== "meetup-join" || !parts[3]) return null;
  let thread: string;
  try {
    thread = decodeURIComponent(parts[3]);
  } catch {
    return null;
  }
  return THREAD.test(thread) ? thread : null;
}

/**
 * A Teams meeting's join link read, or the sentence saying why it is not one. Only `https` links on
 * Microsoft's own Teams hosts are read; a short `/meet/` link names no organizer, so it is refused
 * with where to find the full one; Teams for personal accounts has no Graph transcripts.
 */
export function teamsJoinLink(text: string): TeamsJoinLink | { problem: string } {
  const url = parsedUrl(text);
  if (url?.protocol !== "https:")
    return { problem: "Paste a Teams meeting link, which starts with https://." };
  if (url.hostname === "teams.live.com")
    return { problem: "Teams for personal accounts keeps no transcript OfRecord can read." };
  const cloud = teamsHosts.get(url.hostname);
  if (!cloud) return { problem: "That is not a Microsoft Teams meeting link." };
  if (url.pathname.startsWith("/meet/")) return { problem: SHORT_LINK };
  const threadId = threadOf(url);
  const context = contextOf(url);
  if (!(threadId && context))
    return { problem: "That Teams link names no meeting. Copy it again from the invitation." };
  const canonical = JSON.stringify({ Tid: context.tenantId, Oid: context.organizerId });
  const joinUrl = `https://${url.hostname}/l/meetup-join/${encodeURIComponent(threadId)}/0?context=${encodeURIComponent(canonical)}`;
  return { cloud, ...context, threadId, joinUrl, pasted: text.trim() };
}

export type PlatformState = "waiting" | "fetched" | "blocked_by_policy" | "not_transcribed";

/** How long after a meeting ends OfRecord keeps asking for a transcript Teams may still make. */
const TRANSCRIPT_WAIT_MS = DAY_MS;
/** How often the fallback asks, while it waits. */
export const TRANSCRIPT_POLL_MS = 15 * 60_000;
/** How long after the end the first ask waits: Teams reports about 20 minutes in practice. */
export const TRANSCRIPT_FIRST_ASK_MS = 5 * 60_000;

export interface FetchOutcome {
  /** What the platform answered: transcripts it listed, its policy refusing, or the meeting gone. */
  answered: "transcripts" | "none" | "blocked_by_policy" | "gone";
  /** When the meeting ended, or was due to; null when not known. */
  endsAt: Date | null;
  now: Date;
}

/**
 * Where a fetch leaves a Meeting, and when to ask again: fetched once any transcript is listed;
 * blocked by the tenant's policy at once, since asking again will not change it; not transcribed
 * once a day has passed since the end with none, or once the meeting is gone; otherwise waiting,
 * asked again in a quarter of an hour, or at the end when that is later.
 */
export function platformStateAfter(o: FetchOutcome): { state: PlatformState; askAt: Date | null } {
  if (o.answered === "transcripts") return { state: "fetched", askAt: null };
  if (o.answered === "blocked_by_policy") return { state: "blocked_by_policy", askAt: null };
  if (o.answered === "gone") return { state: "not_transcribed", askAt: null };
  const now = o.now.getTime();
  const ends = o.endsAt?.getTime() ?? now;
  if (now - ends >= TRANSCRIPT_WAIT_MS) return { state: "not_transcribed", askAt: null };
  return {
    state: "waiting",
    askAt: new Date(Math.max(now + TRANSCRIPT_POLL_MS, ends + TRANSCRIPT_FIRST_ASK_MS)),
  };
}

/**
 * The longest a Graph subscription to a Teams resource is granted: 4,320 minutes (three days,
 * https://learn.microsoft.com/en-us/graph/change-notifications-overview), less an hour's margin.
 */
const SUBSCRIPTION_LIFE_MS = (4320 - 60) * 60_000;
const RENEW_BEFORE_MS = DAY_MS;

/** When a subscription ending at `expiresAt` is renewed: a day before, never before `now`. */
export const renewalDue = (expiresAt: Date, now: Date): Date =>
  new Date(Math.max(now.getTime(), expiresAt.getTime() - RENEW_BEFORE_MS));

/** The expiry a subscription asks for: the longest Graph grants from `now`. */
export const subscriptionExpiry = (now: Date): Date =>
  new Date(now.getTime() + SUBSCRIPTION_LIFE_MS);

export interface CalendarEventIn {
  id: string;
  title: string;
  startsAt: string;
  joinUrl: string | null;
}

export interface CaseNames {
  number: number;
  /** The Party's or Record's name, when the Case is about one. */
  recordName: string | null;
  /** The join links of meetings already linked to the Case, read through `teamsJoinLink`. */
  linkedJoinUrls: readonly string[];
}

export type EventMatch = "linked" | "case_number" | "record_name" | null;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (text: string, word: string) =>
  new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}($|[^\\p{L}\\p{N}])`, "iu").test(text);

/** Why `event` is about the Case, the strongest reason first; null when nothing says it is. */
function eventMatch(event: CalendarEventIn, names: CaseNames): EventMatch {
  if (event.joinUrl) {
    const read = teamsJoinLink(event.joinUrl);
    if ("joinUrl" in read && names.linkedJoinUrls.includes(read.joinUrl)) return "linked";
  }
  if (wholeWord(event.title, `Case ${names.number}`)) return "case_number";
  const name = names.recordName?.trim();
  if (name && name.length >= 3 && wholeWord(event.title, name)) return "record_name";
  return null;
}

/**
 * Calendar events as the Case offers them (Granola's "Coming up", narrowed to one Case): those that
 * match first, the already linked first among them, then by start; each with why it matched.
 */
export function eventsForCase<E extends CalendarEventIn>(
  events: readonly E[],
  names: CaseNames,
): (E & { match: EventMatch })[] {
  const rank: Record<NonNullable<EventMatch> | "none", number> = {
    linked: 0,
    case_number: 1,
    record_name: 2,
    none: 3,
  };
  return events
    .map((e) => ({ ...e, match: eventMatch(e, names) }))
    .sort(
      (a, b) =>
        rank[a.match ?? "none"] - rank[b.match ?? "none"] ||
        byCodeUnit(a.startsAt, b.startsAt) ||
        byCodeUnit(a.id, b.id),
    );
}
