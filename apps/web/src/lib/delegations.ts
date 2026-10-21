import type { DelegationRow } from "@ofrecord/schemas";
import { formatDate, formatShortDate } from "@/lib/format";
import type { Undo } from "@/lib/writes";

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
  const several = projects.length > 1;
  const rows: ShownDelegation[] = [];
  const byGroup = new Map<string, ShownDelegation>();
  for (const d of delegations) {
    const grouped = d.group_id ? byGroup.get(d.group_id) : undefined;
    if (grouped) {
      grouped.members.push(d);
      const name = nameOf(d.project_id);
      if (name) grouped.projectNames.push(name);
      continue;
    }
    const name = nameOf(d.project_id);
    const row = {
      id: d.group_id ?? d.id,
      delegation: d,
      members: [d],
      projectNames: (several || d.group_id) && name ? [name] : [],
    };
    rows.push(row);
    if (d.group_id) byGroup.set(d.group_id, row);
  }
  return rows;
}

/** A day as `starts_at` takes it: its start in UTC, as `Until` names the day it holds through. */
export const startOfDay = (day: string): string => new Date(`${day}T00:00:00.000Z`).toISOString();

/**
 * What the Delegate form sends besides where: from whom when not the reader, to whom, the kinds,
 * from the day named (today when none), through the day named, sent as the next midnight UTC as a
 * deadline's day is, and why.
 */
export function delegationFields(
  data: FormData,
  { from, kinds }: { from: string | undefined; kinds: DelegationRow["requirement_kinds"] },
) {
  const text = (name: string) => String(data.get(name) ?? "").trim();
  const until = text("until");
  const starts = text("starts");
  const reason = text("reason");
  return {
    ...(from ? { from_actor_id: from } : {}),
    to_actor_id: text("to_actor_id"),
    requirement_kinds: kinds,
    ...(starts ? { starts_at: startOfDay(starts) } : {}),
    ends_at: until ? new Date(Date.parse(until) + 86_400_000).toISOString() : "",
    ...(reason ? { reason } : {}),
  };
}

/** "Revoked your delegation to Lee Park", with Undo that delegates the rest of its time again. */
export function undoDelegation(shown: ShownDelegation, title: string): Undo {
  const d = shown.delegation;
  const common = {
    from_actor_id: d.from_actor_id,
    to_actor_id: d.to_actor_id,
    requirement_kinds: d.requirement_kinds,
    starts_at: d.starts_at,
    ends_at: d.ends_at,
    reason: UNDONE,
  };
  return {
    title,
    revert: (send) =>
      shown.members.length > 1
        ? send("delegate-across-projects", {
            project_ids: shown.members.map((m) => m.project_id),
            ...common,
          })
        : send("delegate", { project_id: d.project_id, ...common }),
  };
}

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
  const delegates = [...new Set(mine.map((d) => nameOf(d.to_actor_id) ?? "Someone"))];
  const who =
    delegates.length === 1
      ? delegates[0]
      : `${delegates.slice(0, -1).join(", ")} and ${delegates.at(-1)}`;
  return {
    sentence: `Away until ${formatDate(lastDay)}. ${who} ${delegates.length === 1 ? "decides" : "decide"} for you.`,
    short: `Away until ${formatShortDate(lastDay)}`,
    delegations: mine,
  };
}
