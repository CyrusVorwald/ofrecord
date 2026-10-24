import { VIEW_DEFINITION_SCHEMA_VERSION } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { idTaken, notFound, notPermitted } from "../errors.ts";
import { idKey, pagedRowsBy, textKey } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * Saved views of the audit log (owner, 22 October): Views of the `audit_events` target, the same
 * table, ownership, and sharing as a Project's Views, of no Project, read by whoever reads the
 * audit log (row-level security's `views` policy). A private one is its owner's; a shared one is
 * every reader's; each is changed by its owner or an organization administrator. Pins, favourites,
 * and subscriptions stay with the case and record Views, which a list of rows can follow.
 */
const columns = sql`id, name, definition, owner_actor_id, is_shared, created_at, updated_at`;

type StoredAuditView = Omit<z.input<typeof contracts.AuditViewRow>, "definition" | "may_change"> & {
  definition: unknown;
};

const mayChange = (ctx: OperationContext, view: { owner_actor_id: string }) =>
  view.owner_actor_id === ctx.actor.id || ctx.permissions.organization.has("org.manage");

const parsed = (ctx: OperationContext, row: StoredAuditView) => ({
  ...row,
  definition: contracts.AuditViewDefinition.parse(row.definition),
  may_change: mayChange(ctx, row),
});

async function loadAuditView(ctx: OperationContext, viewId: string) {
  const row = await one<StoredAuditView>(
    ctx.tx,
    sql`SELECT ${columns} FROM views WHERE id = ${viewId} AND target = 'audit_events'`,
  );
  if (!row) throw notFound("That view was not found.");
  return row;
}

async function changeable(ctx: OperationContext, viewId: string) {
  const view = await loadAuditView(ctx, viewId);
  if (!mayChange(ctx, view)) throw notPermitted("Only the owner can change this view.");
  return view;
}

const listAuditViews = implement(contracts.listAuditViews, {
  scope: "organization",
  async handler(ctx, input) {
    const found = await pagedRowsBy<StoredAuditView>(
      ctx.tx,
      input,
      {
        name: contracts.listAuditViews.name,
        direction: "asc",
        keys: [textKey(sql`name`), idKey(sql`id`)],
      },
      (p) => sql`SELECT ${columns}${p.keys} FROM views
           WHERE target = 'audit_events' AND project_id IS NULL AND ${p.after} ${p.tail}`,
    );
    return { ...found, items: found.items.map((row) => parsed(ctx, row)) };
  },
});

const createAuditView = implement(contracts.createAuditView, {
  scope: "organization",
  async handler(ctx, input) {
    if (await one(ctx.tx, sql`SELECT 1 FROM views WHERE id = ${input.id}`)) throw idTaken();
    const row = await one<StoredAuditView>(
      ctx.tx,
      sql`INSERT INTO views (id, organization_id, project_id, name, target, definition, definition_schema_version, owner_actor_id, is_shared, created_by_actor_id)
          VALUES (${input.id}, ${ctx.session.organizationId}, NULL, ${input.name}, 'audit_events', ${jsonb(input.definition)}, ${VIEW_DEFINITION_SCHEMA_VERSION}, ${ctx.actor.id}, ${input.is_shared}, ${ctx.actor.id})
          RETURNING ${columns}`,
    );
    if (!row) throw notFound("That view was not saved.");
    return parsed(ctx, row);
  },
});

const updateAuditView = implement(contracts.updateAuditView, {
  scope: "organization",
  async handler(ctx, input) {
    await changeable(ctx, input.view_id);
    const row = await one<StoredAuditView>(
      ctx.tx,
      sql`UPDATE views SET
            name = COALESCE(${input.name ?? null}, name),
            definition = COALESCE(${input.definition ? jsonb(input.definition) : null}::jsonb, definition),
            is_shared = COALESCE(${input.is_shared ?? null}::boolean, is_shared)
          WHERE id = ${input.view_id} RETURNING ${columns}`,
    );
    if (!row) throw notPermitted("Only the owner can change this view.");
    return parsed(ctx, row);
  },
});

const deleteAuditView = implement(contracts.deleteAuditView, {
  scope: "organization",
  async handler(ctx, input) {
    await changeable(ctx, input.view_id);
    const gone = await one(ctx.tx, sql`DELETE FROM views WHERE id = ${input.view_id} RETURNING id`);
    if (!gone) throw notPermitted("Only the owner can delete this view.");
    return { id: input.view_id, deleted: true as const };
  },
});

export const auditViewOperations = [
  listAuditViews,
  createAuditView,
  updateAuditView,
  deleteAuditView,
];
