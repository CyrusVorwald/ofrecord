import type { delegationStandings, Requirement } from "@ofrecord/schemas";
import { localDay } from "../calendar.ts";
import { lastDay } from "../dates.ts";
import type { CaseState, Delegation } from "../state.ts";
import { capitalize, formatDate, joinNames } from "../text.ts";
import { actorName } from "./names.ts";

/**
 * Delegation (2; docs/case-model.md, Authority): the engine decides by `now` which of the Project's
 * delegations hold, as it does for a Policy's effective dates, so a preview and a read as of an
 * instant see the ones in force then.
 */
export function delegationStanding(d: Delegation, now: Date): (typeof delegationStandings)[number] {
  const t = now.getTime();
  if (d.revokedAt && d.revokedAt.getTime() <= t) return "revoked";
  if (t < d.startsAt.getTime()) return "scheduled";
  return t < d.endsAt.getTime() ? "in_force" : "ended";
}

/** The Actors whose delegation in force lets `to` decide a Requirement of `kind` for them now. */
export const delegatorsOf = (state: CaseState, to: string, kind: Requirement["kind"], now: Date) =>
  state.delegations.filter(
    (d) => d.to === to && d.kinds.includes(kind) && delegationStanding(d, now) === "in_force",
  );

/**
 * A delegation as a list of them says it, calling `reader` "you" and naming the last day it holds,
 * since it ends at the next midnight: "Sam Lee delegated reviews to Lee Park until 9 May 2026.";
 * made by another (`by`), "Sam Lee's reviews were delegated to Lee Park by Ada Admin until 9 May
 * 2026."; one not yet started, "... from 3 May 2026 until 9 May 2026."; "Sam Lee's delegation of
 * reviews to Lee Park ended on 9 May 2026."; "Your delegation of reviews to Lee Park was revoked on
 * 5 May 2026."
 */
export function delegationSentence(
  d: Delegation & { by?: string },
  actors: Record<string, string>,
  now: Date,
  reader?: string,
): string {
  const from = actorName(actors, d.from, reader);
  const to = actorName(actors, d.to, reader);
  const whose = from === "you" ? "your" : `${from}'s`;
  const kinds = joinNames(d.kinds.map((k) => `${k}s`));
  // Its days as they were named: in its time zone, where it starts and ends at local midnight.
  const day = (instant: Date) => formatDate(d.timeZone ? localDay(instant, d.timeZone) : instant);
  const until = day(lastDay(d.endsAt));
  const made =
    d.by && d.by !== d.from
      ? `${whose} ${kinds} were delegated to ${to} by ${actorName(actors, d.by, reader)}`
      : `${from} delegated ${kinds} to ${to}`;
  const standing = delegationStanding(d, now);
  if (standing === "in_force") return `${capitalize(made)} until ${until}.`;
  if (standing === "scheduled")
    return `${capitalize(made)} from ${day(d.startsAt)} until ${until}.`;
  const end =
    standing === "revoked" ? `was revoked on ${day(d.revokedAt as Date)}` : `ended on ${until}`;
  return `${capitalize(whose)} delegation of ${kinds} to ${to} ${end}.`;
}

/**
 * What a delegate is told of a delegation to them (wave 7, daily walkthrough D-5), as ServiceNow
 * tells a delegate of the approvals that now reach them: made, "Rowan Reviewer is away until 29
 * October 2026. You decide their reviews and approvals in Purchasing and Subrecipient
 * monitoring."; not yet started, "… away from 2 November 2026 until 6 November 2026. …"; ended
 * early, "Rowan Reviewer is back. Their decisions return to them."; called off before it began,
 * "Rowan Reviewer will not be away from 2 November 2026 after all. Their decisions stay with
 * them."; ended by a manager, "Avery Admin ended Rowan Reviewer's delegation to you. …" (review
 * N2). Its days as they were named, in its time zone.
 */
export function delegationNotice(
  d: Pick<Delegation, "kinds" | "startsAt" | "endsAt" | "timeZone">,
  {
    from,
    projects,
    now,
    ended,
    endedBy,
  }: {
    from: string;
    projects: string[];
    now: Date;
    ended?: "back" | "called_off" | undefined;
    /** Who ended it, where that is not the delegator: a manager of the project's assignments. */
    endedBy?: string | undefined;
  },
): string {
  const day = (instant: Date) => formatDate(d.timeZone ? localDay(instant, d.timeZone) : instant);
  if (ended && endedBy)
    return ended === "back"
      ? `${endedBy} ended ${from}'s delegation to you. Their decisions return to them.`
      : `${endedBy} called off ${from}'s delegation to you from ${day(d.startsAt)}.`;
  if (ended === "back") return `${from} is back. Their decisions return to them.`;
  if (ended === "called_off")
    return `${from} will not be away from ${day(d.startsAt)} after all. Their decisions stay with them.`;
  const until = day(lastDay(d.endsAt));
  const when =
    d.startsAt.getTime() > now.getTime()
      ? `from ${day(d.startsAt)} until ${until}`
      : `until ${until}`;
  const where = projects.length > 0 ? ` in ${joinNames(projects)}` : "";
  return `${from} is away ${when}. You decide their ${joinNames(d.kinds.map((k) => `${k}s`))}${where}.`;
}
