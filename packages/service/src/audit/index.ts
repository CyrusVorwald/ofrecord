import { sql } from "drizzle-orm";
import { z } from "zod";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation } from "../registry/definition.ts";
import { rows } from "../session/index.ts";

/** The application audit log, readable with `org.audit.read` (docs/security.md). */
export const AuditEventRow = z.object({
  id: z.string(),
  kind: z.string(),
  actor_id: z.string().nullable(),
  channel: z.string(),
  subject_kind: z.string().nullable(),
  subject_id: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
  occurred_at: z.string(),
});

export const listAuditEvents = defineOperation({
  name: "list-audit-events",
  group: "audit",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/audit-events",
  input: z.object({
    kind: z.string().optional(),
    from: z.coerce.date().optional(),
    until: z.coerce.date().optional(),
    ...pageInput,
  }),
  output: page(AuditEventRow),
  permissions: ["org.audit.read"],
  phase: 1,
  description: "The organization's audit log: sign-ins, refused commands, process saves, and more.",
  async handler(ctx, input) {
    ctx.require("org.audit.read", null);
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof AuditEventRow>>(
      ctx.tx,
      sql`SELECT id, kind, actor_id, channel, subject_kind, subject_id, detail, occurred_at FROM audit_events
           WHERE (${input.kind ?? null}::text IS NULL OR kind = ${input.kind ?? null}::text)
             AND (${input.from ?? null}::timestamptz IS NULL OR occurred_at >= ${input.from ?? null}::timestamptz)
             AND (${input.until ?? null}::timestamptz IS NULL OR occurred_at < ${input.until ?? null}::timestamptz)
             AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const auditOperations = [listAuditEvents];
