import { calendarWords } from "./history-sentence.ts";
/**
 * The audit log in plain sentences (wave 7, SA-3; docs/security.md, Application audit log): one
 * sentence per event, what was done and to whom, as Slack's audit log reads an action and its
 * entity and Ramp's names the affected user. Who acted is the row's own column, so the sentence
 * leaves them out: "Granted Approver in Purchasing to Rowan Reviewer." The service resolves the
 * names; an id the reader cannot resolve reads as "someone" or is left out, and a kind with no
 * sentence of its own reads as its words, so a new kind is never blank.
 */
export interface AuditTextNames {
  /** The person the act was done to. */
  affected?: string | undefined;
  role?: string | undefined;
  /** A role change's role before it. */
  fromRole?: string | undefined;
  project?: string | undefined;
  /** What the event is about, by its name: a project, a process, a webhook's address, an app. */
  subject?: string | undefined;
}

type Detail = Record<string, unknown>;
type Sentence = (
  d: Detail,
  n: Required<Pick<AuditTextNames, "affected">> & AuditTextNames,
) => string;

const where = (n: AuditTextNames) => (n.project ? ` in ${n.project}` : " across the organization");
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** A working calendar as a settings entry keeps it, in words: "America/New_York, Monday to Friday, …". */
function calendarText(v: unknown): string {
  const c = v as {
    time_zone?: string;
    working_days?: number[];
    holidays?: "us_federal" | "us_federal_dc" | "none";
    closed_days?: string[];
  } | null;
  if (!c?.time_zone || !c.working_days || !c.holidays) return "none";
  return calendarWords({
    timeZone: c.time_zone,
    workingDays: c.working_days,
    holidays: c.holidays,
    ...(c.closed_days?.length ? { closedDays: c.closed_days } : {}),
  }).replace(/^in /, "");
}

/** A setting's value in words: a text or number as it is, a yes or no as on or off, unset as "not set". */
const valueText = (v: unknown) =>
  v === null || v === undefined
    ? "not set"
    : typeof v === "boolean"
      ? v
        ? "on"
        : "off"
      : typeof v === "object"
        ? "a new value"
        : String(v);

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** The reminders as a settings entry keeps them, in words, or the deployment's when unset. */
function remindersText(v: unknown): string {
  const r = v as {
    first_after_days?: number;
    every_days?: number;
    warn_before_days?: number;
    max?: number;
  } | null;
  if (!r || r.first_after_days === undefined || r.every_days === undefined) return "the default";
  if (r.max === 0) return "none";
  return [
    `first after ${plural(r.first_after_days, "working day")}`,
    `then every ${plural(r.every_days, "working day")}`,
    ...(r.warn_before_days
      ? [`a warning ${plural(r.warn_before_days, "working day")} before the deadline`]
      : []),
    `at most ${r.max ?? 0}`,
  ].join(", ");
}

/** A home view as a settings entry keeps it: its kind, and the project's or view's name. */
function homeText(v: unknown): string {
  const h = v as { kind?: string; name?: string } | null;
  if (!h?.kind) return "the Inbox";
  if (h.kind === "inbox") return "the Inbox";
  if (h.kind === "work") return "My work";
  const noun = h.kind === "project" ? "the project" : "the view";
  return h.name ? `${noun} ${h.name}` : `a ${h.kind}`;
}

/** Joining by email domain as a settings entry keeps it: the verified domains and the role. */
function joinText(d: Record<string, unknown>): string {
  const to = d.to as { domains?: string[]; role?: string | null } | null;
  const domains = to?.domains ?? [];
  if (!domains.length) return "Turned off joining by email domain.";
  return `Let anyone with a verified address at ${domains.join(", ")} join as ${to?.role ?? "the join role"}.`;
}

/** The audit watch as a settings entry keeps it: the process, and whether it starts cases. */
function watchText(d: Record<string, unknown>): string {
  const to = d.to as { process_name?: string; starts_cases?: boolean } | null;
  if (!to) return "Turned off the audit watch.";
  const process = to.process_name ?? "a process";
  return to.starts_cases
    ? `Set the audit watch to start ${process} for each new filing.`
    : `Set the audit watch to note new filings for ${process}.`;
}

/**
 * The sentence of each setting a settings entry names (wave 7; review S6): what changed, from what
 * to what, in words. `settingSentenceNames` lists them, which a test holds against every setting
 * the service records, so a new one is given its sentence.
 */
const settingSentences: Record<string, (d: Record<string, unknown>) => string> = {
  name: (d) => `Renamed the organization to ${str(d.to) ?? "a new name"}.`,
  short_name: (d) =>
    str(d.to)
      ? `Set the organization's short name to ${str(d.to)}.`
      : "Cleared the organization's short name.",
  calendar: (d) =>
    `Changed the working calendar from ${calendarText(d.from)} to ${calendarText(d.to)}.`,
  join_domains: joinText,
  reminders: (d) =>
    `Changed the reminders from ${remindersText(d.from)} to ${remindersText(d.to)}.`,
  default_home_view: (d) =>
    `Changed the default home view from ${homeText(d.from)} to ${homeText(d.to)}.`,
  audit_watch: watchText,
  assistant_enabled: (d) =>
    d.to === true ? "Turned the assistant on." : "Turned the assistant off.",
  case_mailbox: (d) =>
    str(d.to) ? `Set the case mailbox to ${str(d.to)}.` : "Turned off the case mailbox.",
  checks_ceiling: (d) =>
    `Changed the check ceiling from ${valueText(d.from)} to ${valueText(d.to)}.`,
  checks_ceiling_profile: (d) =>
    `The deployment changed its check ceiling from ${valueText(d.from)} to ${valueText(d.to)}.`,
  teams_tenant_id: (d) =>
    str(d.to) ? "Connected the Microsoft tenant." : "Disconnected the Microsoft tenant.",
  meeting_capture: (d) =>
    `Changed meeting capture from ${valueText(d.from)} to ${valueText(d.to)}.`,
  meeting_ai: (d) => `Changed meeting notes by AI from ${valueText(d.from)} to ${valueText(d.to)}.`,
  meeting_capture_rules: (d) =>
    `Changed the meeting capture rules to ${plural(Array.isArray(d.to) ? d.to.length : 0, "rule")}.`,
  meeting_notice_text: (d) =>
    str(d.to)
      ? "Changed the notice read when a meeting is captured."
      : "Returned the notice read when a meeting is captured to the default.",
  meeting_acknowledgement: (d) =>
    `Changed how attendees acknowledge capture from ${valueText(d.from)} to ${valueText(d.to)}.`,
  calendar_reading: (d) =>
    d.to === true
      ? "Let people connect their own calendars."
      : d.to === false
        ? "Stopped people connecting their own calendars."
        : "Returned calendar reading to the deployment's default.",
};

/** The settings `settingChanged` has a sentence of its own for. */
export const settingSentenceNames = Object.keys(settingSentences);

/**
 * What a settings change changed (wave 7; the owner's walkthrough of 22 October; review S6): each
 * setting's own sentence, else the setting by name with its value before and after.
 */
function settingChanged(d: Record<string, unknown>): string {
  const setting = String(d.setting ?? "");
  const own = settingSentences[setting];
  if (own) return own(d);
  const name = (setting || "a setting of the organization").replaceAll("_", " ");
  return "from" in d || "to" in d
    ? `Changed ${name} from ${valueText(d.from)} to ${valueText(d.to)}.`
    : `Changed the setting ${name}.`;
}
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const named = (n: AuditTextNames, fallback: string) => n.subject ?? fallback;

const sentences: Record<string, Sentence> = {
  "sign_in.succeeded": () => "Signed in.",
  "sign_in.failed": () => "A sign-in was refused.",
  sign_out: () => "Signed out.",
  "magic_link.issued": () => "Sent a link to decide by email.",
  "magic_link.used": () => "Used a link sent by email.",
  "magic_link.rejected": () => "A link sent by email was refused.",
  "notice.undelivered": () => "A notice did not reach its person.",
  "notice.sent_again": () => "Sent a notice again after its delivery failed.",
  command_refused: () => "A command was refused.",
  "process_version.saved": (_, n) => `Saved a version of ${named(n, "a process")}.`,
  job_failed: () => "Background work ran out of attempts.",
  after_commit_failed: () => "Work after a change failed.",
  rollback_failed: () => "Undoing an outside effect failed.",
  "audit_package.generated": () => "Generated an audit package.",
  "audit_package.renewed": () => "Renewed an audit package's timestamp.",
  "member.invited": (d, n) => `${d.returning === true ? "Invited back" : "Invited"} ${n.affected}.`,
  "member.removed": (_, n) => `Removed ${n.affected}.`,
  "member.joined": (d) =>
    `Joined by their address at ${str(d.email_domain) ?? "an approved domain"}.`,
  "members.exported": (d) => `Exported ${count(num(d.count) ?? 0, "member")} as CSV.`,
  "cases.exported": (d, n) =>
    `Exported ${count(num(d.count) ?? 0, "case")}${n.project ? ` of ${n.project}` : ""} as CSV.`,
  "records.exported": (d) => {
    const one = str(d.object_name)?.toLowerCase() ?? "record";
    return `Exported ${count(num(d.count) ?? 0, one, str(d.object_plural)?.toLowerCase() ?? `${one}s`)} as CSV.`;
  },
  "profile.renamed": (d) =>
    d.source === "identity_provider"
      ? `Took their name from their sign-in: ${str(d.from) ?? "another"} to ${str(d.to) ?? "a new one"}.`
      : `Changed their name from ${str(d.from) ?? "another"} to ${str(d.to) ?? "a new one"}.`,
  "sessions.ended": (d) => `Signed out of ${count(num(d.ended) ?? 0, "other session")}.`,
  "external_participant.invited": (_, n) => `Invited ${n.affected} to take part from outside.`,
  "external_participant.disabled": (_, n) => `Disabled ${n.affected}'s links.`,
  "external_participant.address_corrected": () => "Corrected an outside participant's address.",
  "role.granted": (_, n) => `Granted ${n.role ?? "a role"}${where(n)} to ${n.affected}.`,
  "role.revoked": (_, n) => `Revoked ${n.role ?? "a role"}${where(n)} from ${n.affected}.`,
  "role.changed": (_, n) =>
    `Changed ${n.affected}'s role${where(n)} from ${n.fromRole ?? "another"} to ${n.role ?? "another"}.`,
  "role.updated": (d) => {
    const role = str(d.role_name) ?? "a role";
    const listed = (v: unknown) => (Array.isArray(v) ? v : []);
    if (listed(d.added).includes("project.export")) return `Let ${role} export lists as CSV.`;
    if (listed(d.removed).includes("project.export"))
      return `Stopped ${role} from exporting lists as CSV.`;
    return `Changed what ${role} allows.`;
  },
  "delegation.created": () => "Delegated decisions.",
  "delegation.revoked": () => "Revoked a delegation.",
  "project.created": (_, n) =>
    n.subject ? `Created the project ${n.subject}.` : "Created a project.",
  "project.updated": (d, n) =>
    d.archived === true
      ? `Archived ${named(n, "a project")}.`
      : d.archived === false
        ? `Restored ${named(n, "a project")}.`
        : `Renamed a project to ${str(d.name) ?? named(n, "a new name")}.`,
  "definition.updated": (d) => {
    const noun = str(d.definition) ?? "definition";
    const name = str(d.name);
    const what = name ? `the ${noun} ${name}` : `a ${noun}`;
    if (d.archived === true) return `Archived ${what}.`;
    if (d.archived === false) return `Restored ${what}.`;
    const from = str(d.from);
    return `Renamed ${from ? `the ${noun} ${from}` : `a ${noun}`} to ${name ?? "a new name"}.`;
  },

  "settings.changed": (d) => settingChanged(d),
  "check.overridden": () => "Submitted past a held check, with a reason.",
  "check.decided": () => "A check decided a step.",
  "check.setting_changed": () => "Changed a check's setting.",
  "chat_identity.connected": () => "Connected a chat account.",
  "chat_identity.revoked": () => "A chat account was disconnected.",
  "chat.card_undelivered": () => "An approval card could not be delivered.",
  "chat_workspace.added": () => "Added a Slack workspace.",
  "chat_workspace.removed": () => "Removed a Slack workspace.",
  "chat_workspace.lost": () => "A Slack workspace stopped working.",
  "separation.turned_off": () => "Let the person who submitted a case decide on it.",
  "separation.bypassed": (_, n) =>
    `Acted past separation of duties on a case ${n.affected} started.`,
  "deadlines.recomputed": (d) =>
    `Recomputed ${count(num(d.moved) ?? 0, "open deadline")} on the working calendar.`,
  "oauth_client.allowed": () => "Allowed a client.",
  "oauth_client.revoked": () => "Revoked a client.",
  "oauth.connected": () => "Connected a client.",
  "oauth.refused": () => "A client's sign-in was refused.",
  "oauth.replayed": () => "A client's used code was presented again.",
  "oauth.refresh_reused_in_grace": () =>
    "A client's refresh was answered again with the same tokens, within 30 seconds.",
  "oauth.disconnected": () => "Disconnected a client.",
  "installation.installed": (_, n) => `Installed ${named(n, "an app")}.`,
  "installation.version_submitted": (_, n) =>
    `A new version of ${named(n, "an app")} was submitted.`,
  "installation.changed": (_, n) => `Changed ${named(n, "an app")}.`,
  "installation.uninstalled": (_, n) => `Uninstalled ${named(n, "an app")}.`,
  "installation.token_refused": () => "An app's token request was refused.",
  "webhook.created": () => "Added a webhook.",
  "webhook.changed": () => "Changed a webhook.",
  "webhook.deleted": () => "Deleted a webhook.",
  "webhook.secret_rotated": () => "Rotated a webhook's secret.",
  "webhook.disabled": () => "A webhook was turned off.",
  "webhook.redelivered": () => "Sent a webhook delivery again.",
  "webhook.pinged": () => "Sent a test event to a webhook.",
  "case_callback.cancelled": () => "A callback was cancelled.",
  "client.acted": () => "An outside client acted.",
  "client.refused": () => "An outside client was refused.",
  "client.read": () => "An outside client read a resource.",
  "draft.made": () => "A draft was made for a person to send.",
  "draft.sent": () => "Sent a draft.",
  "draft.discarded": () => "Discarded a draft.",
  "draft.restored": () => "Restored a draft it had discarded.",
  "draft.audit_opened": () => "Opened a draft for audit.",
  "permission_rule.saved": () => "Saved a permission rule.",
  "permission_rule.removed": () => "Removed a permission rule.",
  "permission_mode.changed": () => "Changed a permission mode.",
  "page.frozen": () => "Froze a page into a version.",
  "view.default_changed": () => "Changed a shared view for everyone.",
  "object.naming_changed": () => "Changed what names an object's records.",
  "legal_hold.placed": (d) =>
    str(d.name) ? `Placed the legal hold ${d.name}.` : "Placed a legal hold.",
  "legal_hold.released": () => "Released a legal hold.",
  "legal_hold.reactivated": () => "Reactivated a legal hold.",
  "legal_hold.protection_ended": () => "Ended a released hold's protection early.",
  "legal_hold.exported": () => "Exported what a legal hold covers.",
  "retention.disposed": () => "Removed material on its retention schedule.",
  "audit_log.read": () => "Read the audit log.",
  "audit_log.exported": (d) => `Exported ${count(num(d.count) ?? 0, "audit event")} as CSV.`,
  "organization.exported": () => "Exported the whole organization.",
  "organization.created": () => "Created the organization by signing up.",
  // A list's export names how many rows its file holds, read when it was built (re-check R3-S2).
  "export.ready": (d) => {
    const counts = (d.counts ?? {}) as Record<string, unknown>;
    const rows =
      d.kind === "case_list"
        ? count(num(counts.cases) ?? 0, "case")
        : d.kind === "record_list"
          ? count(num(counts.records) ?? 0, "record")
          : null;
    return rows ? `An export of ${rows} was built.` : "An export was built.";
  },
  "export.downloaded": () => "Downloaded an export.",
  "export.expired": () => "An export expired and its file was removed.",
};

/** A kind with no sentence of its own, said as its words: "meeting.capture_paused" "Meeting capture paused." */
const kindWords = (kind: string) => {
  const words = kind.replaceAll(/[._]/g, " ").trim();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
};

/** The sentence for one event. */
export function auditText(kind: string, detail: Detail, names: AuditTextNames = {}): string {
  const sentence = sentences[kind];
  return sentence
    ? sentence(detail, { ...names, affected: names.affected ?? "someone" })
    : kindWords(kind);
}
