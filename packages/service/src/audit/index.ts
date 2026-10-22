import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import { refused } from "../errors.ts";
import { assembleExport } from "../exports/assemble.ts";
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

/** A sitting: one reader's reads of the audit log within it are recorded once. */
const SITTING_MS = 10 * 60 * 1000;

/**
 * Seeing the audit log is itself recorded (wave 7, SA-3), before anything is read, as an opening of
 * a Draft for audit is: the first page of a read writes `audit_log.read` with its filters, once per
 * reader in ten minutes, so a reader refining a search does not fill the log with themselves.
 */
async function recordRead(ctx: OperationContext, filter: AuditFilter) {
  const since = new Date(ctx.now.getTime() - SITTING_MS);
  const recent = await one(
    ctx.tx,
    sql`SELECT 1 FROM audit_events
         WHERE organization_id = ${ctx.session.organizationId} AND actor_id = ${ctx.actor.id}
           AND kind = 'audit_log.read' AND occurred_at > ${since} LIMIT 1`,
  );
  if (recent) return;
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "audit_log.read",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "organization",
    subjectId: ctx.session.organizationId,
    detail: { filters: recordedFilter(filter) },
  });
}

const listAuditEvents = implement(contracts.listAuditEvents, {
  scope: "organization",
  async handler(ctx, { direction, limit, cursor, ...filter }) {
    ctx.require("org.audit.read", null);
    if (cursor === undefined) await recordRead(ctx, filter);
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
      sql`SELECT count(*)::int AS count FROM (SELECT 1 FROM ${from} WHERE ${where} LIMIT ${contracts.MAX_EXPORTED_EVENTS + 1}) x`,
      "count",
    );
    if (count > contracts.MAX_EXPORTED_EVENTS)
      throw refused({
        code: "export-too-large",
        message: `An export holds at most ${contracts.MAX_EXPORTED_EVENTS.toLocaleString("en-US")} events. Narrow the time range.`,
      });
    const id = uuidv7();
    const filters = recordedFilter(filter);
    await ctx.tx.execute(
      sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, counts, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, 'audit_log', ${jsonb(filters)}, ${ctx.now}, ${jsonb({ events: count })}, ${ctx.now}, ${ctx.actor.id})`,
    );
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
