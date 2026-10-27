import type { QueryClient } from "@tanstack/react-query";
import { formatAgo } from "@/lib/format";
import { administers, type Session } from "@/lib/session";
import { grantList, type Member, memberList, projectList, roleList } from "@/lib/tables";

// The members table (wave 7, SA-2), as Linear's Members: search by name or email, a status
// filter, groups by status, and each member's standing, joined, and last seen in words.

export const memberStatusNames = {
  active: "Active",
  invited: "Invited",
  removed: "Removed",
} as const satisfies Record<Member["status"], string>;
export type MemberStatus = keyof typeof memberStatusNames;
export const memberStatuses = Object.keys(memberStatusNames) as MemberStatus[];

/** What the members table's address holds: the search and the status chosen. */
export interface MembersSearch {
  q?: string;
  status?: MemberStatus;
  invite?: true;
}

/** The members table's address, read as `validateSearch` reads it. */
export function validateMembersSearch(search: Record<string, unknown>): MembersSearch {
  const q = typeof search.q === "string" && search.q.trim() ? search.q.trim() : undefined;
  const status = memberStatuses.find((s) => s === search.status);
  return {
    ...(q ? { q } : {}),
    ...(status ? { status } : {}),
    ...(search.invite === true || search.invite === "true" ? { invite: true as const } : {}),
  };
}

/** The members whose name or email holds `q`, of `status` when chosen, by name. */
export const membersShown = (members: readonly Member[], { q, status }: MembersSearch) => {
  const words = q?.toLowerCase();
  return members
    .filter((m) => !status || m.status === status)
    .filter(
      (m) =>
        !words ||
        m.display_name.toLowerCase().includes(words) ||
        m.email.toLowerCase().includes(words),
    )
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
};

/** The members in groups by status, Active, Invited, then Removed, leaving out an empty one. */
export const memberGroups = (members: readonly Member[]) =>
  memberStatuses
    .map((status) => ({ status, members: members.filter((m) => m.status === status) }))
    .filter((g) => g.members.length > 0);

/**
 * A day as the reader's own clock shows it, "24 October 2026": a delegation ends at local midnight
 * in the zone its days were named in, which for a colleague is most often the reader's too.
 */
const localDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const formatLocalDay = (instant: string): string => localDay.format(new Date(instant));

/** The last day a delegation holds, ending at the next midnight: the instant just before its end. */
const lastDayOf = (endsAt: string) => new Date(Date.parse(endsAt) - 1).toISOString();

/**
 * A member's standing beyond their group, in words: "Invited 3 days ago" (their latest invitation),
 * "Invitation cancelled" for one removed before they joined, "Away until 24 October 2026", or
 * nothing.
 */
export function standingOf(member: Member, now = new Date()): string | undefined {
  if (member.status === "invited")
    return `Invited ${formatAgo(member.invited_at ?? member.created_at, now)}`;
  if (member.status === "removed" && member.joined_at === null) return "Invitation cancelled";
  if (member.status === "active" && member.away_until)
    return `Away until ${formatLocalDay(lastDayOf(member.away_until))}`;
  return undefined;
}

/** A month and year, as Linear's Joined column says it: "Oct 2026". */
const month = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export const formatMonth = (instant: string): string => month.format(new Date(instant));

/** When a member was last seen, in words: "Just now", "2 hours ago", "Never" before their first sign-in. */
export function lastSeenText(member: Member, now = new Date()): string {
  if (!member.last_seen_at) return "Never";
  const ago = formatAgo(member.last_seen_at, now);
  return ago.charAt(0).toUpperCase() + ago.slice(1);
}

/** The addresses an invite names, split at commas, semicolons, spaces, and line breaks, each once. */
export const emailsOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean),
  ),
];

/**
 * What Members and a member's page read before they show, for a reader who administers anyone: the
 * members, the roles, the grants and the projects. Here, not with the page, so a route's loader
 * brings no page into the first load.
 */
export async function loadMembers({
  queryClient,
  session,
}: {
  queryClient: QueryClient;
  session: Session;
}): Promise<void> {
  if (!administers(session)) return;
  await Promise.all([
    queryClient.ensureQueryData(memberList),
    queryClient.ensureQueryData(roleList),
    queryClient.ensureQueryData(grantList),
    queryClient.ensureQueryData(projectList),
  ]);
}
