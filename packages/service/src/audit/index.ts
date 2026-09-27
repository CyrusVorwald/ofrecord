import type { AuditEventRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { pagedRows } from "../pagination.ts";
import { implement } from "../registry/definition.ts";

/** The application audit log, readable with `org.audit.read` (docs/security.md). */
export const listAuditEvents = implement(contracts.listAuditEvents, {
  scope: "organization",
  async handler(ctx, input) {
    ctx.require("org.audit.read", null);
    return pagedRows<z.input<typeof AuditEventRow>>(
      ctx.tx,
      input,
      contracts.listAuditEvents.name,
      sql`id`,
      (
        p,
      ) => sql`SELECT id, kind, actor_id, channel, subject_kind, subject_id, detail, occurred_at FROM audit_events
           WHERE (${input.kind ?? null}::text IS NULL OR kind = ${input.kind ?? null}::text)
             AND (${input.from ?? null}::timestamptz IS NULL OR occurred_at >= ${input.from ?? null}::timestamptz)
             AND (${input.until ?? null}::timestamptz IS NULL OR occurred_at < ${input.until ?? null}::timestamptz)
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const auditOperations = [listAuditEvents];
