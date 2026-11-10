import {
  type AtOnceNoticeKind,
  type HeldNoticeKind,
  heldNoticeKinds,
  type NotificationMode,
} from "@ofrecord/schemas/lists";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiFetch } from "./api";
import { everyPage } from "./collections";
import { clockWords } from "./format";
import { keys, readFreshness } from "./keys";
import { administersOrganization, type Session } from "./session";

// Notification settings (docs/client/settings.md, Settings): how the reader hears of each kind
// of notice they may change, the kinds always sent at once, and the time zone their daily summary
// comes by, which the browser reports on the first load that finds none.

/**
 * How Add to Slack comes back (`?slack=`), as the API sends it (apps/api/src/chat.ts): added,
 * cancelled in Slack, or `expired`, the reader signed out before Slack sent them back, so nothing
 * was done. A route reads only these from its address, and each page's words are a `Record` of
 * them, so an outcome no page says fails the typecheck.
 */
export const slackInstallReturns = ["added", "cancelled", "expired"] as const;
export type SlackInstallReturn = (typeof slackInstallReturns)[number];
/** How Sign in with Slack comes back, as Add to Slack does but `connected`. */
export const slackSignInReturns = ["connected", "cancelled", "expired"] as const;
export type SlackSignInReturn = (typeof slackSignInReturns)[number];

export const notificationPreferencesOptions = queryOptions({
  queryKey: keys.notificationPreferences(),
  staleTime: readFreshness.notificationPreferences.ms,
  queryFn: ({ signal }) => apiFetch("get-notification-preferences", {}, { signal }),
});

/** The reader's Teams and Slack accounts approval cards reach, and where the deployment draws them (ADR 0014). */
export const chatIdentitiesOptions = queryOptions({
  queryKey: keys.chatIdentities(),
  staleTime: readFreshness.chatIdentities.ms,
  queryFn: ({ signal }) => apiFetch("list-chat-identities", {}, { signal }),
});

/** The organization's Slack workspaces, and whether the deployment draws cards in Slack (ADR 0014). */
export const chatWorkspacesOptions = queryOptions({
  queryKey: keys.chatWorkspaces(),
  staleTime: readFreshness.chatWorkspaces.ms,
  queryFn: ({ signal }) => everyPage("list-chat-workspaces", {}, signal),
});

/** Each kind the reader may change, by what it tells them of. */
export const heldKindLabels: Record<HeldNoticeKind, { label: string; description: string }> = {
  mentioned: { label: "Mentions", description: "Someone mentions you in a comment." },
  replied: { label: "Replies", description: "Someone replies to your comment." },
  decided: {
    label: "Decisions",
    description: "Someone decides on a case you follow.",
  },
  commented: {
    label: "Comments",
    description: "Someone comments on a case you follow.",
  },
  checks_ceiling_raised: {
    label: "Check ceiling",
    description: "This deployment lets checks do more in your organization.",
  },
  view_matched: {
    label: "Subscribed views",
    description: "A case newly matches a view you subscribe to.",
  },
};

/**
 * The kinds the reader is shown a choice for: Check ceiling only to whoever manages the whole
 * organization (`org.manage` across it), the members the server tells of a raised ceiling.
 */
export const kindsFor = (session: Session): HeldNoticeKind[] =>
  heldNoticeKinds.filter(
    (kind) => kind !== "checks_ceiling_raised" || administersOrganization(session),
  );

export const modeLabels: Record<NotificationMode, string> = {
  immediate: "At once",
  daily: "Daily summary",
  off: "Off",
};

/** The kinds always sent at once, by what they tell the reader of. */
export const atOnceLabels: Record<AtOnceNoticeKind, string> = {
  assigned: "Something is waiting on you",
  reassigned: "Something is reassigned to you",
  returned: "A case is returned to you",
  overdue: "Something waiting on you is overdue",
  reminder: "A reminder of something still waiting on you",
  due_soon: "Something waiting on you is due soon",
  resent: "A new link you asked for",
  invited: "An invitation to join",
  job_failed: "Something OfRecord could not do for you",
  meeting_invited: "An invitation to a meeting on a case",
  no_one_able: "A step no one can act on, where you manage assignments",
  export_ready: "An export you asked for is ready to download",
  import_done: "An import you started is done, or could not be",
  delegated: "Someone's decisions are yours while they are away",
  delegation_ended: "Someone you covered for is back",
};

/** Why the kinds above have no setting (principle 5). */
export const AT_ONCE_REASON =
  "These ask you to act, and their email carries what you need to act on it, so they always come at once.";

/** When the summary comes: "Each morning at 08:00, Europe/London.", in the reader's format (S11). */
export const summaryLine = (zone: string | null, hour: number): string =>
  `Each morning at ${clockWords(hour, 0)}, ${zone ?? "UTC"}.`;

/** The IANA time zone this browser reports, or undefined where it reports none. */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Every IANA time zone this browser knows, for the reader to choose from, `current` among them. */
export function timeZones(current: string | null): string[] {
  const known = Intl.supportedValuesOf("timeZone");
  return current && !known.includes(current) ? [current, ...known] : known;
}

/**
 * Reports the device's time zone once, for a Member who has not chosen one on Profile and whose
 * stored zone is unknown or another device's, so the daily summary comes at 08:00 where they are
 * (review S6); a soft write of their own, and a failure leaves it for the next load.
 */
export async function reportTimeZone(queryClient: QueryClient, session: Session): Promise<void> {
  const zone = browserTimeZone();
  if (!session.member || !zone || !reportable(session.member, zone)) return;
  try {
    await apiFetch("update-notification-preferences", { time_zone: zone, time_zone_chosen: false });
  } catch {
    return;
  }
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.session() }),
    queryClient.invalidateQueries({ queryKey: keys.notificationPreferences() }),
  ]);
}

const reportable = (member: NonNullable<Session["member"]>, device: string): boolean =>
  !member.time_zone_chosen && member.time_zone !== device;

/** Runs `reportTimeZone` once for the session shown. */
export function useReportTimeZone(queryClient: QueryClient, session: Session): void {
  const device = browserTimeZone();
  const due = session.member !== null && device !== undefined && reportable(session.member, device);
  useEffect(() => {
    if (due) void reportTimeZone(queryClient, session);
  }, [queryClient, due, session]);
}
