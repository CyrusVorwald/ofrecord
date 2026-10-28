/**
 * The audit log's search and filters (wave 7, SA-3), kept in the address so Back undoes them, as
 * the members table's are: words, who acted, what kind, a time window, and acts on one's own item,
 * as Ramp's audit log filters them.
 */
export interface AuditSearch {
  q?: string;
  actor?: string;
  kind?: string;
  time?: AuditWindow;
  own?: true;
  open?: true;
  /** The saved view the filters came from (owner, 22 October). */
  view?: string;
}

/** The time windows the log offers, newest first, as Klaviyo's activity log's Timeframe. */
export const auditWindows = {
  day: "Last 24 hours",
  week: "Last 7 days",
  month: "Last 30 days",
  quarter: "Last 90 days",
} as const;
export type AuditWindow = keyof typeof auditWindows;
const windowDays: Record<AuditWindow, number> = { day: 1, week: 7, month: 30, quarter: 90 };

/** The kinds an administrator looks for most, by what they record; the API takes any kind. */
export const auditKindNames: Record<string, string> = {
  "sign_in.succeeded": "Sign-ins",
  "sign_in.failed": "Refused sign-ins",
  "member.invited": "Invitations",
  "member.removed": "Removals",
  "role.granted": "Roles granted",
  "role.revoked": "Roles revoked",
  "role.changed": "Roles changed",
  "role.updated": "Role permissions changed",
  "delegation.created": "Delegations",
  "settings.changed": "Settings changed",
  "separation.bypassed": "Separation of duties bypassed",
  "process_version.saved": "Process versions saved",
  "permission_rule.saved": "Permission rules saved",
  "installation.installed": "Apps installed",
  "webhook.created": "Webhooks added",
  "legal_hold.placed": "Legal holds placed",
  "audit_log.read": "Audit log read",
  "audit_log.exported": "Audit log exported",
  "organization.exported": "Organization exported",
  "export.downloaded": "Exports downloaded",
  "members.exported": "Members exported",
  "cases.exported": "Cases exported",
  "records.exported": "Records exported",
  "profile.renamed": "Names changed",
  "sessions.ended": "Other sessions ended",
};

const one = <T extends string>(value: unknown, allowed: readonly T[]) =>
  allowed.find((a) => a === value);

export function validateAuditSearch(search: Record<string, unknown>): AuditSearch {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const q = text(search.q);
  const actor = text(search.actor);
  const kind = text(search.kind);
  const time = one(search.time, Object.keys(auditWindows) as AuditWindow[]);
  const yes = (v: unknown) => v === true || v === "true";
  return {
    ...(q ? { q } : {}),
    ...(actor ? { actor } : {}),
    ...(kind ? { kind } : {}),
    ...(time ? { time } : {}),
    ...(yes(search.own) ? { own: true as const } : {}),
    ...(yes(search.open) ? { open: true as const } : {}),
    ...(text(search.view) ? { view: text(search.view) as string } : {}),
  };
}

/** A saved view's definition: the search and filters, nothing of the page's own state. */
export function viewDefinition(s: AuditSearch) {
  return {
    ...(s.q ? { q: s.q } : {}),
    ...(s.actor ? { actor: s.actor } : {}),
    ...(s.kind ? { kind: s.kind } : {}),
    ...(s.time ? { time: s.time } : {}),
    ...(s.own ? { own: true as const } : {}),
  };
}

/** Whether the filters shown are a view's own, the order of their keys aside. */
export const sameDefinition = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Whether any filter or words narrow the log. */
export const narrowed = (s: AuditSearch) => Boolean(s.q || s.actor || s.kind || s.time || s.own);

/** What `list-audit-events` and `export-audit-log` are asked, the window counted back from `now`. */
export function auditFilter(s: AuditSearch, now = new Date()) {
  return {
    ...(s.q ? { q: s.q } : {}),
    ...(s.actor ? { actor_id: s.actor } : {}),
    ...(s.kind ? { kind: s.kind } : {}),
    ...(s.own ? { own: true } : {}),
    ...(s.time
      ? { from: new Date(now.getTime() - windowDays[s.time] * 86_400_000).toISOString() }
      : {}),
  };
}

/** Who acted, as a row says it: a person or App by name, the System as OfRecord. */
export const whoActed = (actorId: string | null, nameOf: (id: string) => string | null) =>
  actorId === null ? "OfRecord" : (nameOf(actorId) ?? "Someone");

/** How an act reached OfRecord, in words: the channel as the glossary says it. */
export function channelText(channel: string): string {
  if (channel.startsWith("mcp:")) return `MCP client ${channel.slice(4)}`;
  if (channel.startsWith("app:")) return `App ${channel.slice(4)}`;
  const named: Record<string, string> = {
    web: "Web",
    email: "Email",
    api: "API",
    portal: "Portal",
    system: "OfRecord",
    assistant: "Assistant",
    teams: "Teams",
    slack: "Slack",
    check: "Check",
    fac: "FAC",
  };
  return named[channel] ?? channel;
}

/** What an event is about, by its subject's kind: its name, and the settings page it is on. */
const subjects: Record<string, { label: string; to?: (id: string) => string }> = {
  member: { label: "Member", to: () => "/settings/members" },
  role_grant: { label: "Role grant", to: () => "/settings/members" },
  delegation: { label: "Delegation", to: () => "/settings/delegations" },
  project: { label: "Project", to: () => "/settings/projects" },
  organization: { label: "Organization", to: () => "/settings/organization" },
  webhook: { label: "Webhook", to: (id) => `/settings/webhooks/${id}` },
  installation: { label: "App", to: (id) => `/settings/apps/${id}` },
  export: { label: "Export", to: () => "/settings/exports" },
  legal_hold: { label: "Legal hold", to: () => "/settings/holds" },
  chat_workspace: { label: "Slack workspace", to: () => "/settings/organization" },
  oauth_client: { label: "Client", to: () => "/settings/connections" },
  case: { label: "Case" },
  draft: { label: "Draft" },
};

/** The "On what" of a row: the subject's name and, where it has one, a link to its settings. */
export function onWhat(
  subjectKind: string | null,
  subjectId: string | null,
): { label: string; to?: string } | null {
  if (!subjectKind) return null;
  const known = subjects[subjectKind];
  if (!known) return { label: subjectKind.replaceAll("_", " ") };
  return known.to && subjectId
    ? { label: known.label, to: known.to(subjectId) }
    : { label: known.label };
}
