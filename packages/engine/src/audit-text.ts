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
  "members.exported": (d) => `Exported ${count(num(d.count) ?? 0, "member")} as CSV.`,
  "external_participant.invited": (_, n) => `Invited ${n.affected} to take part from outside.`,
  "external_participant.disabled": (_, n) => `Disabled ${n.affected}'s links.`,
  "external_participant.address_corrected": () => "Corrected an outside participant's address.",
  "role.granted": (_, n) => `Granted ${n.role ?? "a role"}${where(n)} to ${n.affected}.`,
  "role.revoked": (_, n) => `Revoked ${n.role ?? "a role"}${where(n)} from ${n.affected}.`,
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

  "settings.changed": (d) =>
    d.setting === "name"
      ? `Renamed the organization to ${str(d.to) ?? "a new name"}.`
      : `Changed the setting ${String(d.setting ?? "of the organization").replaceAll("_", " ")}.`,
  "check.overridden": () => "Submitted past a held check, with a reason.",
  "check.decided": () => "A check decided a requirement.",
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
  "export.ready": () => "An export was built.",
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
