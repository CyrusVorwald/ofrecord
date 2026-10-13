import { uuidv7 } from "@ofrecord/db/ids";
import {
  processFilters,
  VIEW_DEFINITION_SCHEMA_VERSION,
  type ViewRow,
  viewDefinitionSchemas,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { idTaken, invalid, notFound, notPermitted, ServiceError } from "../errors.ts";
import { idKey, pagedRowsBy, textKey } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";

/**
 * Views (docs/api-surface.md, Collaboration; docs/data-model.md, views): a saved `list-cases`
 * query in a Project, private to its owner or shared with the Project. A View is a preference, a
 * soft write with no history; its events are read by its owner alone unless it is or was shared
 * (DECISIONS.md, a View is a preference its owner deletes), so a private View reveals nothing to
 * the Project. As Linear and GitHub keep saved views, anyone who can read the Project keeps private
 * Views; sharing one, or changing or deleting a shared one, takes `project.write` for its owner,
 * and anyone who manages the Project's definitions may change or delete a shared View, so a removed
 * Member's shared Views can still be managed. Row-level security holds the same rule; since a
 * change it refuses would touch no row and say nothing, the rule is checked here after reading, and
 * the caller is told.
 */
const columns = sql`id, project_id, name, target, process_id, object_id, definition, definition_schema_version, owner_actor_id, is_shared, created_at, updated_at, created_by_actor_id`;

type StoredView = Omit<z.input<typeof ViewRow>, "definition" | "may_change" | "may_share"> & {
  definition: unknown;
};

/**
 * A stored View with its definition read by the schema version it was stored under, and what the
 * caller may do with it by the rules `update-view` and `delete-view` enforce.
 */
function parsed(ctx: OperationContext, row: StoredView): z.input<typeof ViewRow> {
  const schema = viewDefinitionSchemas[row.definition_schema_version];
  if (!schema)
    throw new Error("A view is stored under a definition version this build does not know.");
  const owner = row.owner_actor_id === ctx.actor.id;
  return {
    ...row,
    definition: schema.parse(row.definition),
    may_change: changeRefusal(ctx, row, row.is_shared) === null,
    may_share: owner && mayShare(ctx, row.project_id),
  };
}

async function loadView(ctx: OperationContext, projectId: string, viewId: string) {
  const row = await one<StoredView>(
    ctx.tx,
    sql`SELECT ${columns} FROM views WHERE id = ${viewId} AND project_id = ${projectId} AND target = 'cases'`,
  );
  if (!row) throw notFound("That view was not found.");
  return parsed(ctx, row);
}

/** Case Views by id as `get-view` answers them, those the caller cannot read left out (ADR 0012). */
export async function viewsByIds(ctx: OperationContext, ids: readonly string[]) {
  const found = await rows<StoredView>(
    ctx.tx,
    sql`SELECT ${columns} FROM views
         WHERE id = ANY(${uuidArray([...ids])}) AND target = 'cases' AND ${ctx.permissions.projectFilter("project.read")}
         ORDER BY id`,
  );
  return found.map((row) => parsed(ctx, row));
}

const held = (ctx: OperationContext, projectId: string, permission: string) =>
  ctx.permissions.project(projectId).has(permission);

/** Sharing a View, or changing a shared one as its owner: write access, or managing definitions. */
const mayShare = (ctx: OperationContext, projectId: string) =>
  held(ctx, projectId, "project.write") || held(ctx, projectId, "project.definitions.manage");

const shareRefusal = "Sharing a view, or changing a shared one, needs write access to the project.";

/**
 * Why the caller may not change a View and leave it shared or private as `shared` says, or null
 * when they may: its owner, sharing only with write access; or, for a shared View that stays
 * shared, whoever manages the Project's definitions. The check and every read judge by this.
 */
function changeRefusal(
  ctx: OperationContext,
  view: Pick<StoredView, "project_id" | "owner_actor_id" | "is_shared">,
  shared: boolean,
): string | null {
  if (view.owner_actor_id === ctx.actor.id) {
    return (view.is_shared || shared) && !mayShare(ctx, view.project_id) ? shareRefusal : null;
  }
  if (!held(ctx, view.project_id, "project.definitions.manage")) {
    return "Only the owner can change this view.";
  }
  return shared ? null : "Only the owner can make a shared view private.";
}

/** The View, when the caller may change it and leave it shared or private as `shared` says. */
async function changeableView(
  ctx: OperationContext,
  projectId: string,
  viewId: string,
  shared: (view: z.input<typeof ViewRow>) => boolean,
) {
  const view = await loadView(ctx, projectId, viewId);
  const refusal = changeRefusal(ctx, view, shared(view));
  if (refusal) throw notPermitted(refusal);
  return view;
}

/**
 * A definition that filters by a Stage, Requirement, or Milestone names one of a Process, so the
 * View must name the Process. An id the Process's current version no longer has is kept, and the
 * View still loads: the list simply matches no Case by it.
 */
function requireProcessFor(
  definition: z.input<typeof ViewRow>["definition"],
  processId: string | null,
) {
  if (processId !== null) return;
  if (processFilters.some((key) => definition.filters[key] !== undefined)) {
    throw invalid("Choose a process before filtering by its stages or requirements.", [
      {
        path: ["process_id"],
        message: "is required when the filters name a stage, requirement, or milestone",
      },
    ]);
  }
}

/** A Process named by a View is one of the View's Project, else not found. */
async function requireProcess(ctx: OperationContext, projectId: string, processId: string | null) {
  if (processId === null) return;
  const process = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM processes WHERE id = ${processId} AND project_id = ${projectId}`,
  );
  if (!process) throw notFound("That process was not found.");
}

/**
 * A View's change (ADR 0012). Row-level security reads its events by `owner_actor_id` and `shared`,
 * which is true while it is shared and on the change that made it private, so the Project learns a
 * shared View left it; a deleted View has no row to read the rule from, hence the payload.
 */
function viewEvent(
  ctx: OperationContext,
  type: "view.created" | "view.updated" | "view.deleted",
  view: { id: string; project_id: string; owner_actor_id: string; shared: boolean },
): void {
  ctx.emit([
    {
      type,
      subjectId: view.id,
      projectId: view.project_id,
      payload: { view_id: view.id, owner_actor_id: view.owner_actor_id, shared: view.shared },
    },
  ]);
}

const listViews = implement(contracts.listViews, {
  scope: "project",
  async handler(ctx, input) {
    // By name, by code unit, then the id, as a list of saved views reads.
    const found = await pagedRowsBy<StoredView>(
      ctx.tx,
      input,
      {
        name: contracts.listViews.name,
        direction: "asc",
        keys: [textKey(sql`name`), idKey(sql`id`)],
      },
      (p) => sql`SELECT ${columns}${p.keys} FROM views
           WHERE project_id = ${input.project_id} AND target = ${input.target}
             AND ${p.after} ${p.tail}`,
    );
    return { ...found, items: found.items.map((row) => parsed(ctx, row)) };
  },
});

const getView = implement(contracts.getView, {
  scope: "project",
  async handler(ctx, input) {
    return loadView(ctx, input.project_id, input.view_id);
  },
});

const createView = implement(contracts.createView, {
  scope: "project",
  async handler(ctx, input) {
    if (input.is_shared && !mayShare(ctx, input.project_id)) throw notPermitted(shareRefusal);
    requireProcessFor(input.definition, input.process_id ?? null);
    await requireProcess(ctx, input.project_id, input.process_id ?? null);
    const id = input.id ?? uuidv7();
    const inserted = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO views (id, organization_id, project_id, name, target, process_id, definition, definition_schema_version, owner_actor_id, is_shared, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${input.name}, 'cases', ${input.process_id ?? null},
                  ${jsonb(input.definition)}, ${VIEW_DEFINITION_SCHEMA_VERSION}, ${ctx.actor.id}, ${input.is_shared}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted.length === 0) throw idTaken();
    viewEvent(ctx, "view.created", {
      id,
      project_id: input.project_id,
      owner_actor_id: ctx.actor.id,
      shared: input.is_shared,
    });
    return loadView(ctx, input.project_id, id);
  },
});

const updateView = implement(contracts.updateView, {
  scope: "project",
  async handler(ctx, input) {
    const view = await changeableView(
      ctx,
      input.project_id,
      input.view_id,
      (v) => input.is_shared ?? v.is_shared,
    );
    const processId = input.process_id === undefined ? view.process_id : input.process_id;
    const definition = input.definition ?? view.definition;
    requireProcessFor(definition, processId);
    await requireProcess(ctx, input.project_id, processId);
    // A View is one person's intent, so a stale copy is refused rather than merged (DECISIONS.md).
    // A change that changes nothing writes nothing, so other open copies stay current.
    const expected = input.expected_updated_at ?? null;
    const current = sql`(${expected}::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = ${expected}::timestamptz)`;
    const after = sql`(${input.name ?? view.name}, ${processId}::uuid, ${jsonb(definition)}, ${VIEW_DEFINITION_SCHEMA_VERSION}::int, ${input.is_shared ?? view.is_shared}::boolean)`;
    const updated = await one(
      ctx.tx,
      sql`UPDATE views SET (name, process_id, definition, definition_schema_version, is_shared) = ${after}
           WHERE id = ${view.id} AND ${current}
             AND (name, process_id, definition, definition_schema_version, is_shared) IS DISTINCT FROM ${after}
          RETURNING id`,
    );
    if (
      !updated &&
      !(await one(ctx.tx, sql`SELECT 1 FROM views WHERE id = ${view.id} AND ${current}`))
    ) {
      throw new ServiceError("conflict", "This view changed since you opened it.");
    }
    if (updated) {
      viewEvent(ctx, "view.updated", {
        ...view,
        shared: view.is_shared || (input.is_shared ?? view.is_shared),
      });
    }
    return loadView(ctx, input.project_id, view.id);
  },
});

const deleteView = implement(contracts.deleteView, {
  scope: "project",
  async handler(ctx, input) {
    const view = await changeableView(ctx, input.project_id, input.view_id, (v) => v.is_shared);
    const gone = await one(ctx.tx, sql`DELETE FROM views WHERE id = ${view.id} RETURNING id`);
    if (!gone) throw notFound("That view was not found.");
    viewEvent(ctx, "view.deleted", { ...view, shared: view.is_shared });
    return { id: view.id, deleted: true as const };
  },
});

export const viewOperations = [listViews, getView, createView, updateView, deleteView];
