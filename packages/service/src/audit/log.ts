import { uuidv7 } from "@ofrecord/db/ids";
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
  "notice.undelivered",
  "command_refused",
  "process_version.saved",
  "job_failed",
  "after_commit_failed",
  "rollback_failed",
  "audit_package.generated",
  "member.invited",
  "member.removed",
  "external_participant.invited",
  "external_participant.disabled",
  "role.granted",
  "role.revoked",
  "delegation.created",
  "delegation.revoked",
  "project.created",
  "project.updated",
  "settings.changed",
  "check.overridden",
  "check.decided",
  "check.setting_changed",
  "chat_identity.connected",
  "chat_identity.revoked",
  "chat.card_undelivered",
  "separation.turned_off",
  "separation.bypassed",
  "deadlines.recomputed",
  "oauth_client.allowed",
  "oauth_client.revoked",
  "oauth.connected",
  "oauth.refused",
  "oauth.replayed",
  "oauth.disconnected",
  "client.acted",
  "client.refused",
  "draft.made",
  "draft.sent",
  "draft.discarded",
  "draft.audit_opened",
  "permission_rule.saved",
  "permission_rule.removed",
  "permission_mode.changed",
] as const;

export type AuditKind = (typeof auditKinds)[number];

/** The application audit log (docs/security.md): what the case history does not record. */
export interface AuditEntry {
  kind: AuditKind;
  actorId: string | null;
  channel: string;
  subjectKind?: string;
  subjectId?: string;
  detail?: Record<string, unknown>;
}

export async function audit(tx: Tx, scope: Scope, entry: AuditEntry): Promise<string> {
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO audit_events (id, organization_id, kind, actor_id, channel, subject_kind, subject_id, detail, occurred_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${entry.kind}, ${entry.actorId}, ${entry.channel}, ${entry.subjectKind ?? null}, ${entry.subjectId ?? null}, ${jsonb(entry.detail ?? {})}, ${scope.now}, ${scope.actorId})`,
  );
  return id;
}
