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
import { idTaken, invalid, notFound, notPermitted } from "../errors.ts";
import { idKey, pagedRowsBy, textKey } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * Views (docs/api-surface.md, Collaboration; docs/data-model.md, views): a saved `list-cases`
 * query in a Project, private to its owner or shared with the Project. A View is a preference, a
 * soft write with no history and no events. As Linear and GitHub keep saved views, anyone who can
 * read the Project keeps private Views; sharing one, or changing or deleting a shared one, takes
 * `project.write` for its owner, and anyone who manages the Project's definitions may change or
 * delete a shared View, so a removed Member's shared Views can still be managed. Row-level
 * security holds the same rule; since a change it refuses would touch no row and say nothing, the
 * rule is checked here after reading, and the caller is told.
 */
const columns = sql`id, project_id, name, target, process_id, object_id, definition, definition_schema_version, owner_actor_id, is_shared, created_at, updated_at, created_by_actor_id`;

type StoredView = Omit<z.input<typeof ViewRow>, "definition"> & { definition: unknown };

/** A stored View with its definition read by the schema version it was stored under. */
function parsed(row: StoredView): z.input<typeof ViewRow> {
  const schema = viewDefinitionSchemas[row.definition_schema_version];
  if (!schema)
    throw new Error("A view is stored under a definition version this build does not know.");
  return { ...row, definition: schema.parse(row.definition) };
}

async function loadView(ctx: OperationContext, projectId: string, viewId: string) {
  const row = await one<StoredView>(
    ctx.tx,
    sql`SELECT ${columns} FROM views WHERE id = ${viewId} AND project_id = ${projectId} AND target = 'cases'`,
  );
  if (!row) throw notFound("That view was not found.");
  return parsed(row);
}

const held = (ctx: OperationContext, projectId: string, permission: string) =>
  ctx.permissions.project(projectId).has(permission);

/** Sharing a View, or changing a shared one as its owner: write access, or managing definitions. */
const mayShare = (ctx: OperationContext, projectId: string) =>
  held(ctx, projectId, "project.write") || held(ctx, projectId, "project.definitions.manage");

const shareRefused = () =>
  notPermitted("Sharing a view, or changing a shared one, needs write access to the project.");

/**
 * The View, when the caller may change it and leave it shared or private as `shared` says: its
 * owner, sharing only with write access; or, for a shared View that stays shared, whoever manages
 * the Project's definitions.
 */
async function changeableView(
  ctx: OperationContext,
  projectId: string,
  viewId: string,
  shared: (view: z.input<typeof ViewRow>) => boolean,
) {
  const view = await loadView(ctx, projectId, viewId);
  if (view.owner_actor_id === ctx.actor.id) {
    if ((view.is_shared || shared(view)) && !mayShare(ctx, projectId)) throw shareRefused();
    return view;
  }
  if (!held(ctx, projectId, "project.definitions.manage")) {
    throw notPermitted("Only the owner can change this view.");
  }
  if (!shared(view)) throw notPermitted("Only the owner can make a shared view private.");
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

export const listViews = implement(contracts.listViews, {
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
    return { ...found, items: found.items.map(parsed) };
  },
});

export const getView = implement(contracts.getView, {
  scope: "project",
  async handler(ctx, input) {
    return loadView(ctx, input.project_id, input.view_id);
  },
});

export const createView = implement(contracts.createView, {
  scope: "project",
  async handler(ctx, input) {
    if (input.is_shared && !mayShare(ctx, input.project_id)) throw shareRefused();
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
    return loadView(ctx, input.project_id, id);
  },
});

export const updateView = implement(contracts.updateView, {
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
    await ctx.tx.execute(
      sql`UPDATE views SET name = ${input.name ?? view.name}, process_id = ${processId},
            definition = ${jsonb(definition)}, definition_schema_version = ${VIEW_DEFINITION_SCHEMA_VERSION},
            is_shared = ${input.is_shared ?? view.is_shared}
           WHERE id = ${view.id}`,
    );
    return loadView(ctx, input.project_id, view.id);
  },
});

export const deleteView = implement(contracts.deleteView, {
  scope: "project",
  async handler(ctx, input) {
    const view = await changeableView(ctx, input.project_id, input.view_id, (v) => v.is_shared);
    await ctx.tx.execute(sql`DELETE FROM views WHERE id = ${view.id}`);
    return { id: view.id, deleted: true as const };
  },
});

export const viewOperations = [listViews, getView, createView, updateView, deleteView];
