import type { DelegationRow } from "@ofrecord/schemas";
import { keys } from "@/lib/keys";
import type { Undo } from "@/lib/writes";

/** What a delegation's write reads again: the delegations, the members' away, My work, and every case. */
export const delegationReads = [
  keys.lists("delegations"),
  keys.lists("assignments"),
  keys.lists("members"),
  keys.everyCase(),
];

// Delegations as the settings and the user menu show them (wave 7, SA-6): those made together
// across projects as one row, the reader's away line, and the Undo of a revoke.

/** A row of the Delegations list: one delegation, or the first of several made together. */
export interface ShownDelegation {
  id: string;
  delegation: DelegationRow;
  /** Every delegation of the row: one, or all of its group. */
  members: DelegationRow[];
  /** The projects it covers by name, when the reader sees several projects. */
  projectNames: string[];
}

/** The reason an Undo records, so the audit log says why the delegation came back. */
const UNDONE = "Undo of the revoke a moment before.";

/**
 * The delegations as rows: those sharing a `group_id` as one, under the first, its projects named;
 * one alone names its project when the reader sees several.
 */
export function delegationGroups(
  delegations: readonly DelegationRow[],
  projects: readonly { id: string; name: string }[],
): ShownDelegation[] {
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name;
  // Each group's delegations, in the order the first of each was made; one alone is its own.
  const byKey = new Map<string, DelegationRow[]>();
  for (const d of delegations) {
    const key = d.group_id ?? d.id;
    byKey.set(key, [...(byKey.get(key) ?? []), d]);
  }
  return [...byKey].map(([id, members]) => {
    const grouped = members.length > 1 || Boolean(members[0]?.group_id);
    const named = grouped || projects.length > 1 ? members : [];
    return {
      id,
      // A group reads as one still holding or waiting, where any is: one a manager ended alone does not speak for it.
      delegation: members.find(holds) ?? (members[0] as DelegationRow),
      members,
      projectNames: named.flatMap((m) => nameOf(m.project_id) ?? []),
    };
  });
}

/** Whether a delegation still holds or waits to. */
const holds = (d: DelegationRow) => d.standing === "in_force" || d.standing === "scheduled";

/** The delegations a revoke of the row would end: those still holding or waiting that the reader may end. */
export const endedByRevoke = (shown: ShownDelegation): DelegationRow[] =>
  shown.members.filter((m) => holds(m) && m.may_revoke);

/** The wall-clock time `instant` shows in `timeZone`, read as if it were UTC, in milliseconds. */
function wallTime(instant: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/**
 * The instant `day` (`YYYY-MM-DD`) begins in `timeZone`: its local midnight, as the engine's
 * `localTime` reads one, so a delegation planned on a New York evening for tomorrow waits for New
 * York's tomorrow, never UTC's (wave 7, SA-6).
 */
export function zonedMidnight(day: string, timeZone: string): string {
  const wall = Date.parse(`${day}T00:00:00.000Z`);
  const first = wall - (wallTime(wall, timeZone) - wall);
  const found = wall - (wallTime(first, timeZone) - first);
  return new Date(wallTime(found, timeZone) === wall ? found : first).toISOString();
}

/** The day after `day`, `YYYY-MM-DD`. */
const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/** What the Delegate form holds, each day `YYYY-MM-DD` or empty. */
export interface DelegateValues {
  to: string;
  starts: string;
  until: string;
  reason: string;
}

/**
 * What the Delegate form sends besides where: from whom when not the reader, to whom, the kinds,
 * from the day named (today when none), through the day named, each day at its local midnight in
 * the reader's `timeZone`, which is sent with them, and why.
 */
export function delegationFields(
  values: DelegateValues,
  {
    from,
    kinds,
    timeZone,
  }: { from: string | undefined; kinds: DelegationRow["requirement_kinds"]; timeZone: string },
) {
  const until = values.until.trim();
  const starts = values.starts.trim();
  const reason = values.reason.trim();
  return {
    ...(from ? { from_actor_id: from } : {}),
    to_actor_id: values.to,
    requirement_kinds: kinds,
    ...(starts ? { starts_at: zonedMidnight(starts, timeZone) } : {}),
    // It holds through the day chosen, to the midnight that ends it there.
    ends_at: until ? zonedMidnight(nextDay(until), timeZone) : "",
    time_zone: timeZone,
    ...(reason ? { reason } : {}),
  };
}

/**
 * "Revoked your delegation to Lee Park", with Undo that delegates the rest of their time again:
 * only those the revoke ended, never one someone else had ended before (wave 7, SA-6).
 */
export function undoDelegation(shown: ShownDelegation, title: string): Undo {
  const ended = endedByRevoke(shown);
  const [d] = ended;
  if (!d) return { title };
  const common = {
    from_actor_id: d.from_actor_id,
    to_actor_id: d.to_actor_id,
    requirement_kinds: d.requirement_kinds,
    starts_at: d.starts_at,
    ends_at: d.ends_at,
    ...(d.time_zone ? { time_zone: d.time_zone } : {}),
    reason: UNDONE,
  };
  return {
    title,
    revert: (send) =>
      ended.length > 1
        ? send("delegate-across-projects", {
            project_ids: ended.map((m) => m.project_id),
            ...common,
          })
        : send("delegate", { project_id: d.project_id, ...common }),
  };
}

/** A day in `timeZone`, long or short: "24 October 2026", "24 Oct". */
const dayIn = (instant: string, timeZone: string, month: "long" | "short") =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month,
    ...(month === "long" ? { year: "numeric" } : {}),
    timeZone,
  }).format(new Date(instant));

/**
 * The reader's away line (wave 7, SA-6): while a delegation they made is in force, "Away until 24
 * October 2026. Lee Park decides for you." with the delegations it rests on; else undefined.
 * Away is a delegation, not a second mechanism: the reader is still asked, and the delegate may
 * decide for them too.
 */
export function awayOf(
  delegations: readonly DelegationRow[],
  me: string,
  nameOf: (id: string) => string | null | undefined,
): { sentence: string; short: string; delegations: DelegationRow[] } | undefined {
  const mine = delegations.filter((d) => d.from_actor_id === me && d.standing === "in_force");
  if (mine.length === 0) return undefined;
  const last = mine.reduce((a, b) => (a.ends_at > b.ends_at ? a : b));
  const lastDay = new Date(Date.parse(last.ends_at) - 1).toISOString();
  // Its last day as it was named, in the zone it was named in.
  const zone = last.time_zone ?? "UTC";
  const delegates = [...new Set(mine.map((d) => nameOf(d.to_actor_id) ?? "Someone"))];
  const who =
    delegates.length === 1
      ? delegates[0]
      : `${delegates.slice(0, -1).join(", ")} and ${delegates.at(-1)}`;
  return {
    sentence: `Away until ${dayIn(lastDay, zone, "long")}. ${who} ${delegates.length === 1 ? "decides" : "decide"} for you.`,
    short: `Away until ${dayIn(lastDay, zone, "short")}`,
    delegations: mine,
  };
}

interface Directory {
  members: readonly { id: string; actor_id: string; display_name: string; status: string }[];
  grants: readonly { member_id: string; role_id: string; project_id: string | null }[];
  roles: readonly { id: string; permissions: readonly string[] }[];
}

/**
 * Why `delegate` could not decide for others in `project`, as the server would refuse them (wave
 * 7, SA-6): they must read every case there and complete assignments, from their grants in it or
 * across the organization; undefined when they can.
 */
export function cannotDelegateTo(
  delegate: string,
  project: { id: string; name: string },
  { members, grants, roles }: Directory,
): string | undefined {
  const member = members.find((m) => m.actor_id === delegate);
  if (!member) return undefined;
  const held = new Set(
    grants
      .filter(
        (g) => g.member_id === member.id && (g.project_id === null || g.project_id === project.id),
      )
      .flatMap((g) => roles.find((r) => r.id === g.role_id)?.permissions ?? []),
  );
  const reads = held.has("project.cases.read_all");
  const decides = held.has("project.assignments.complete");
  if (reads && decides) return undefined;
  const what =
    !reads && !decides ? "read every case or decide" : !reads ? "read every case" : "decide";
  return `${member.display_name} cannot ${what} in ${project.name}.`;
}
