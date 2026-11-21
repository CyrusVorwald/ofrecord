import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { groupDigits } from "@ofrecord/schemas/number-format";
import { sql } from "drizzle-orm";
import { refused } from "../errors.ts";
import { exportChanged } from "../events.ts";
import { assembleExport } from "../exports/assemble.ts";
import { exportLimits } from "../exports/limits.ts";
import { sha256Hex } from "../hash.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { audit } from "./log.ts";
import {
  type AuditFilter,
  auditColumns,
  auditFrom,
  listed,
  type ReadEvent,
  recordedFilter,
} from "./read.ts";

/** A sitting: one reader's reads of the audit log with the same filters within it are recorded once. */
const SITTING_MS = 10 * 60 * 1000;

/**
 * Seeing the audit log is itself recorded (wave 7, SA-3), before anything is read, as an opening of
 * a Draft for audit is: a read writes `audit_log.read` with its filters and their hash unless this
 * reader's last recorded read, within ten minutes, had the same filters. Whether a page carries a
 * cursor decides nothing, since a cursor is the caller's to send: paging on, or refining nothing,
 * is one sitting; any other filters, on any channel, are a read of their own.
 */
async function recordRead(ctx: OperationContext, filter: AuditFilter) {
  const filters = recordedFilter(filter);
  const hash = sha256Hex(canonical(filters));
  const last = await one<{ occurred_at: Date; hash: string | null }>(
    ctx.tx,
    sql`SELECT occurred_at, detail->>'filters_hash' AS hash FROM audit_events
         WHERE organization_id = ${ctx.session.organizationId} AND actor_id = ${ctx.actor.id}
           AND kind = 'audit_log.read'
         ORDER BY occurred_at DESC, id DESC LIMIT 1`,
  );
  const sameSitting =
    last !== undefined &&
    last.hash === hash &&
    ctx.now.getTime() - last.occurred_at.getTime() < SITTING_MS;
  if (sameSitting) return;
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "audit_log.read",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "organization",
    subjectId: ctx.session.organizationId,
    detail: { filters, filters_hash: hash },
  });
}

const listAuditEvents = implement(contracts.listAuditEvents, {
  scope: "organization",
  async handler(ctx, { direction, limit, cursor, ...filter }) {
    await recordRead(ctx, filter);
    const { from, where } = auditFrom(filter);
    const page = await pagedRowsBy<ReadEvent>(
      ctx.tx,
      { limit, cursor },
      {
        name: `${contracts.listAuditEvents.name}:${direction}`,
        direction,
        keys: [idKey(sql`e.id`)],
      },
      (p) => sql`SELECT ${auditColumns} FROM ${from} WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    return { items: page.items.map(listed), next_cursor: page.next_cursor };
  },
});

/**
 * Asks for the audit log as CSV (wave 7, SA-3), as filtered, up to now: refused past the limit
 * before anything else, then recorded with the filters and the count, then built in the background.
 */
const exportAuditLog = implement(contracts.exportAuditLog, {
  scope: "organization",
  async handler(ctx, input) {
    const filter = { ...input, until: input.until ?? ctx.now };
    const { from, where } = auditFrom(filter);
    const { count } = await exactlyOne<{ count: number }>(
      ctx.tx,
      sql`SELECT count(*)::int AS count FROM (SELECT 1 FROM ${from} WHERE ${where} LIMIT ${exportLimits.events + 1}) x`,
      "count",
    );
    if (count > exportLimits.events)
      throw refused({
        code: "export-too-large",
        message: `An export holds at most ${groupDigits(String(exportLimits.events))} events. Narrow the time range.`,
      });
    const id = uuidv7();
    const filters = recordedFilter(filter);
    await ctx.tx.execute(
      sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, counts, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, 'audit_log', ${jsonb(filters)}, ${ctx.now}, ${jsonb({ events: count })}, ${ctx.now}, ${ctx.actor.id})`,
    );
    ctx.emit([exportChanged(id, "queued")]);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "audit_log.exported",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "export",
      subjectId: id,
      detail: { export_id: id, filters, count },
    });
    await assembleExport.enqueue(ctx.tx, scopeOf(ctx), { export_id: id });
    return { export_id: id, count };
  },
});

export const auditOperations = [listAuditEvents, exportAuditLog];
