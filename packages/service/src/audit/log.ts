import { uuidv7 } from "@ofrecord/db/ids";
import type { Channel } from "@ofrecord/schemas";
import type { AuditSubjectKind } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import type { Scope } from "../scope.ts";
import type { Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * Every kind the service writes to the application audit log. Each is named in docs/security.md,
 * Application audit log, and a test holds the two together.
 */
export const auditKinds = [
  "sign_in.succeeded",
  "sign_in.failed",
  "sign_out",
  "magic_link.issued",
  "magic_link.used",
  "magic_link.rejected",
  /** An External Participant's access code set, entered, entered wrong, and locked (wave 7). */
  "access_code.set",
  "access_code.entered",
  "access_code.failed",
  "access_code.locked",
  "notice.undelivered",
  /** A notice sent again after its delivery failed (wave 5). */
  "notice.sent_again",
  "command_refused",
  "process_version.saved",
  "job_failed",
  "after_commit_failed",
  "rollback_failed",
  "audit_package.generated",
  /** A package's archive timestamp renewed before its certificate ended (wave 5 fix phase). */
  "audit_package.renewed",
  "member.invited",
  "member.removed",
  /** Someone joined by their address's domain (owner, 22 October), with the domain and the role. */
  "member.joined",
  /** The members exported as CSV, with how many and the search and status the table had (wave 7). */
  "members.exported",
  /** A case list or a records list exported as CSV, with how many and what it was filtered by (wave 7, RL-1). */
  "cases.exported",
  "records.exported",
  /** A member's own name changed, with the name before and after (wave 7, SA-13). */
  "profile.renamed",
  /** A member ended their other sessions, with how many (wave 7, SA-13). */
  "sessions.ended",
  "external_participant.invited",
  "external_participant.disabled",
  /** An External Participant's address corrected after a delivery failure (wave 5). */
  "external_participant.address_corrected",
  "role.granted",
  "role.revoked",
  "role.changed",
  /** A permission switched on a Role, with what was added and taken away (owner, 27 October). */
  "role.updated",
  "delegation.created",
  "delegation.revoked",
  "project.created",
  "project.updated",
  /** A process, form, or policy renamed, archived, or restored (wave 7, AU-4). */
  "definition.updated",
  "settings.changed",
  "check.overridden",
  "check.decided",
  "check.setting_changed",
  "chat_identity.connected",
  "chat_identity.revoked",
  "chat.card_undelivered",
  "chat_workspace.added",
  "chat_workspace.removed",
  "chat_workspace.lost",
  "separation.turned_off",
  "separation.bypassed",
  "deadlines.recomputed",
  "oauth_client.allowed",
  "oauth_client.revoked",
  "oauth.connected",
  "oauth.refused",
  "oauth.replayed",
  "oauth.refresh_reused_in_grace",
  "installation.installed",
  "installation.version_submitted",
  "installation.changed",
  "installation.uninstalled",
  "installation.token_refused",
  "webhook.created",
  "webhook.changed",
  "webhook.deleted",
  "webhook.secret_rotated",
  "webhook.disabled",
  "webhook.redelivered",
  "webhook.pinged",
  "case_callback.cancelled",
  "oauth.disconnected",
  "client.acted",
  "client.refused",
  /** An outside client read an MCP resource (wave 6; ADR 0016, section 6). */
  "client.read",
  "draft.made",
  "draft.sent",
  "draft.discarded",
  /** A discard undone while it was held (wave 7, eow-c C8). */
  "draft.restored",
  "draft.audit_opened",
  "permission_rule.saved",
  "permission_rule.removed",
  "permission_mode.changed",
  /** A page frozen into a Version (ADR 0016, section 5): the revision, its chain's hash, the Version. */
  "page.frozen",
  /** A Meeting added to a Case (wave 6; ADR 0018). */
  "meeting.created",
  /** Audible audio arrived for 30 seconds with nothing transcribed, and when it came back (wave 6). */
  "meeting.capture_degraded",
  "meeting.capture_recovered",
  /** Asking to capture refused by a capture rule, with the rules that blocked it. */
  "meeting.capture_refused",
  /** Each layer of notice and consent, beside its `meeting_consent_events` row (ADR 0018, section 6). */
  "meeting.notice_sent",
  "meeting.gate_answered",
  "meeting.notice_spoken",
  "meeting.notice_repeated",
  "meeting.acknowledged",
  "meeting.notified_by_announcement",
  "meeting.paused",
  "meeting.resumed",
  "meeting.stopped",
  "meeting.objected",
  "meeting.speaker_excluded",
  "meeting.redacted",
  /** A context item tied to a Case, suggested, confirmed, unlinked, or dismissed (wave 6, slice K1). */
  "context.linked",
  "context.suggested",
  "context.confirmed",
  "context.unlinked",
  "context.dismissed",
  /**
   * A Teams meeting linked to a Case; a transcript uploaded; a platform's transcript fetched or
   * refused by its tenant's policy; a forged notification refused (wave 6, slice C).
   */
  "meeting.linked",
  "meeting.transcript_uploaded",
  "meeting.transcript_fetched",
  "meeting.transcript_blocked",
  "meeting.transcript_not_made",
  "meeting.notification_refused",
  /** A person connected or disconnected their own calendar, read only (wave 6, slice C). */
  "calendar.connected",
  "calendar.disconnected",
  /** A person connected or disconnected their own account at a context app, read only (wave 6, slice K2). */
  "context_account.connected",
  "context_account.disconnected",
  /** A shared View's default filter or display for everyone changed (wave 6). */
  "view.default_changed",
  /**
   * Which Attribute names an Object's Records changed (wave 7): chosen by an admin, the first text or record Attribute of an Object that named nothing (`first`), or the rule
   * again once the chosen one was archived; from and to, and how many cases it retitles.
   */
  "object.naming_changed",
  /**
   * A legal hold placed, released, reactivated, or its protection after release ended early by a
   * records officer, its placing with its scope; an export under one,
   * with what it read by kind and the export's hash; and what the disposal job removed, by class,
   * with the record of it (wave 6, slice F).
   */
  "legal_hold.placed",
  "legal_hold.released",
  "legal_hold.reactivated",
  "legal_hold.protection_ended",
  "legal_hold.exported",
  "retention.disposed",
  /** A reader opened the audit log, once in ten minutes, with the filters of that read (wave 7, SA-3). */
  "audit_log.read",
  /** The audit log asked for as CSV, with the filters and how many events, before it is built. */
  "audit_log.exported",
  /** The whole organization asked for as a ZIP, before anything is read (wave 7, SET-X6). */
  "organization.exported",
  /**
   * An Organization made by its first administrator's own sign-up, with the domain of the address
   * the identity provider verified (wave 7, OWN-2); an operator's command records none.
   */
  "organization.created",
  /** An export built, with its file's SHA-256, size, and counts; downloaded; its file removed at expiry. */
  "export.ready",
  "export.downloaded",
  "export.expired",
] as const;

export type AuditKind = (typeof auditKinds)[number];

/** The application audit log (docs/security.md): what the case history does not record. */
export interface AuditEntry {
  kind: AuditKind;
  actorId: string | null;
  channel: Channel;
  subjectKind?: AuditSubjectKind;
  subjectId?: string;
  /**
   * The person the act was done to (wave 7, SA-3; every kind with one but the self-service ones,
   * owner, 22 October), by their Actor, or by their Member row, the case's starter, or the Draft's
   * owner, which the insert reads; equal to `actorId` when someone acted on their own item.
   */
  affected?:
    | { actorId: string }
    | { memberId: string }
    | { caseStarterOf: string }
    | { draftOwnerOf: string };
  detail?: Record<string, unknown>;
}

/** The affected Actor as the insert reads it. */
function affectedOf(entry: AuditEntry) {
  const a = entry.affected;
  if (!a) return sql`NULL::uuid`;
  if ("actorId" in a) return sql`${a.actorId}::uuid`;
  if ("memberId" in a) return sql`(SELECT actor_id FROM members WHERE id = ${a.memberId})`;
  if ("draftOwnerOf" in a)
    return sql`(SELECT owner_actor_id FROM drafts WHERE id = ${a.draftOwnerOf})`;
  return sql`(SELECT created_by_actor_id FROM cases WHERE id = ${a.caseStarterOf})`;
}

export async function audit(tx: Tx, scope: Scope, entry: AuditEntry): Promise<string> {
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO audit_events (id, organization_id, kind, actor_id, channel, subject_kind, subject_id, affected_actor_id, detail, occurred_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${entry.kind}, ${entry.actorId}, ${entry.channel}, ${entry.subjectKind ?? null}, ${entry.subjectId ?? null}, ${affectedOf(entry)}, ${jsonb(entry.detail ?? {})}, ${scope.now}, ${scope.actorId})`,
  );
  return id;
}
