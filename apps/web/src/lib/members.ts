import { formatAgo, formatDate } from "@/lib/format";
import type { Member } from "@/lib/tables";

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

/** The last day a delegation holds, ending at the next midnight: the day before its end's instant. */
const lastDayOf = (endsAt: string) => new Date(Date.parse(endsAt) - 1).toISOString();

/**
 * A member's standing beyond their group, in words: "Invited 3 days ago", "Away until 24 October
 * 2026", or nothing.
 */
export function standingOf(member: Member, now = new Date()): string | undefined {
  if (member.status === "invited") return `Invited ${formatAgo(member.created_at, now)}`;
  if (member.status === "active" && member.away_until)
    return `Away until ${formatDate(lastDayOf(member.away_until))}`;
  return undefined;
}

/** A month and year, as Linear's Joined column says it: "Oct 2026". */
const month = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export const formatMonth = (instant: string): string => month.format(new Date(instant));

/** When a member was last seen, in words: "2 hours ago", "Never" before their first sign-in. */
export const lastSeenText = (member: Member, now = new Date()): string =>
  member.last_seen_at ? formatAgo(member.last_seen_at, now) : "Never";

/** The addresses an invite names, split at commas, semicolons, spaces, and line breaks, each once. */
export const emailsOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s,;]+/)
      .map((e) => e.trim())
      .filter(Boolean),
  ),
];
