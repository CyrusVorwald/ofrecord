import type { AuditSubjectKind } from "@ofrecord/schemas/lists";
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

export { whoActed } from "./tables";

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

/** What an audit row reads of its event to say what it is about. */
export interface AuditSubject {
  subject_kind: string | null;
  subject_id: string | null;
  /** The Project the subject lies in, where the reader may read it. */
  project_id: string | null;
  /** The subject by name where its kind alone does not say it: "Case 12". */
  subject_name: string | null;
  detail: Record<string, unknown>;
  /** Who acted: a draft opens only for the one who wrote it. */
  actor_id: string | null;
}

type Link = (
  event: AuditSubject & { subject_id: string },
  slug: string | undefined,
  reader: string | undefined,
) => string | undefined;
const page =
  (path: string): Link =>
  () =>
    path;

/**
 * What an event can be about, by its subject's kind (the closed `auditSubjectKinds`, so none goes
 * unnamed): its name, and where it is shown, a case by its Project, a person by their page.
 */
const subjects: Record<AuditSubjectKind, { label: string; to?: Link }> = {
  access_code: { label: "Access code" },
  actor: { label: "Person" },
  audit_package: { label: "Audit package" },
  case: {
    label: "Case",
    to: (e, slug) => (slug ? `/projects/${slug}/cases/${e.subject_id}` : undefined),
  },
  chat_card: { label: "Chat card" },
  chat_identity: { label: "Chat account", to: page("/settings/integrations") },
  chat_workspace: { label: "Slack workspace", to: page("/settings/organization") },
  context_item: { label: "Context" },
  delegation: { label: "Delegation", to: page("/settings/delegations") },
  delivery_failure: { label: "Failed delivery" },
  // A draft is its writer's alone, so it links only for them; for anyone else it would not open.
  draft: {
    label: "Draft",
    to: (e, _slug, reader) =>
      reader && e.actor_id === reader ? `/drafts/${e.subject_id}` : undefined,
  },
  export: { label: "Export", to: page("/settings/exports") },
  external_participant: { label: "Outside participant", to: page("/settings/members") },
  form: { label: "Form" },
  installation: { label: "App", to: (e) => `/settings/apps/${e.subject_id}` },
  job: { label: "Background job" },
  legal_hold: { label: "Legal hold", to: page("/settings/holds") },
  magic_link: { label: "Emailed link" },
  meeting: { label: "Meeting" },
  member: { label: "Member", to: (e) => `/settings/members/${e.subject_id}` },
  notification: { label: "Notice" },
  oauth_client: { label: "Client", to: page("/settings/connections") },
  oauth_grant: { label: "Client access", to: page("/settings/connections") },
  object: { label: "Object" },
  operation: { label: "Operation" },
  organization: { label: "Organization", to: page("/settings/organization") },
  page: { label: "Page" },
  permission_mode: { label: "Permissions", to: page("/settings/permissions") },
  permission_rule: { label: "Permission rule", to: page("/settings/permissions") },
  policy: { label: "Policy" },
  process: { label: "Process" },
  process_version: { label: "Process version" },
  project: {
    label: "Project",
    to: (_e, slug) => (slug ? `/settings/projects/${slug}` : "/settings/projects"),
  },
  resource: { label: "Resource" },
  role: { label: "Role", to: page("/settings/roles") },
  role_grant: {
    label: "Role grant",
    to: (e) =>
      typeof e.detail.member_id === "string"
        ? `/settings/members/${e.detail.member_id}`
        : "/settings/members",
  },
  session: { label: "Sign-in" },
  view: { label: "View" },
  webhook: { label: "Webhook", to: (e) => `/settings/webhooks/${e.subject_id}` },
};

const isKind = (kind: string): kind is AuditSubjectKind => Object.hasOwn(subjects, kind);

/**
 * The "On what" of a row (final review SA-3): the subject by name, "Case 12", else its kind's, and
 * a link where it is shown, a case's within its Project by `slugOf`, a draft for its writer, the
 * `reader`, alone; null with no subject.
 */
export function onWhat(
  event: AuditSubject,
  slugOf: (projectId: string) => string | undefined = () => undefined,
  reader?: string,
): { label: string; to?: string } | null {
  const kind = event.subject_kind;
  if (!kind) return null;
  if (!isKind(kind)) return { label: kind.replaceAll("_", " ") };
  const known = subjects[kind];
  const label = event.subject_name ?? known.label;
  const slug = event.project_id ? slugOf(event.project_id) : undefined;
  const to =
    known.to && event.subject_id
      ? known.to({ ...event, subject_id: event.subject_id }, slug, reader)
      : undefined;
  return to ? { label, to } : { label };
}
