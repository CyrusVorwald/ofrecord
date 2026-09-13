import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import type { Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/** The application audit log (docs/security.md): what the case history does not record. */
export interface AuditEntry {
  kind: string;
  actorId: string | null;
  channel: string;
  subjectKind?: string;
  subjectId?: string;
  detail?: Record<string, unknown>;
}

export async function audit(
  tx: Tx,
  scope: { organizationId: string; by: string; now: Date },
  entry: AuditEntry,
): Promise<string> {
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO audit_events (id, organization_id, kind, actor_id, channel, subject_kind, subject_id, detail, occurred_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${entry.kind}, ${entry.actorId}, ${entry.channel}, ${entry.subjectKind ?? null}, ${entry.subjectId ?? null}, ${jsonb(entry.detail ?? {})}, ${scope.now}, ${scope.by})`,
  );
  return id;
}
