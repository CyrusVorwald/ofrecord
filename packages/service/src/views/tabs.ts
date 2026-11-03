import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sharesViews } from "@ofrecord/schemas/view-permissions";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, notFound, notPermitted } from "../errors.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { integerArray, lockTx, uuidArray } from "../sql.ts";

/**
 * Views pinned as tabs (docs/api-surface.md, Collaboration; wave 6): a shared View of Cases shown
 * as a tab on a Process's page or a Record's page, as Linear's `Facet` pins a saved view on a
 * team's or project's page. A page's tabs are everyone's, so pinning, moving, and removing one
 * takes what sharing a View takes; row-level security holds the same rule (`TAB_CHANGE`).
 */

type Row = z.input<typeof contracts.ViewTabRow>;
const columns = sql`id, project_id, view_id, source, process_id, record_id, position, created_at, updated_at, created_by_actor_id`;

/** The page a tab is on, as a predicate: a Process's or a Record's. */
const onPage = (page: {
  process_id?: string | null | undefined;
  record_id?: string | null | undefined;
}): SQL =>
  page.process_id
    ? sql`process_id = ${page.process_id}::uuid`
    : sql`record_id = ${page.record_id ?? null}::uuid`;

/** A page's tabs in order: by position, then when pinned, then the id. */
const pageTabs = (ctx: OperationContext, projectId: string, page: Parameters<typeof onPage>[0]) =>
  rows<Row>(
    ctx.tx,
    sql`SELECT ${columns} FROM view_tabs WHERE project_id = ${projectId} AND ${onPage(page)}
         ORDER BY position, created_at, id`,
  );

/**
 * Whether the caller may share a View with the Project, change a shared one as its owner, or pin
 * one as a tab (`sharesViews`, which the client asks too).
 */
export const mayShareViews = (ctx: OperationContext, projectId: string) =>
  sharesViews(ctx.permissions.project(projectId));
const pinRefusal = "Pinning a view as a tab needs write access to the project.";

/**
 * Holds the page's tabs until the transaction ends, so a pin's position and a move's new order are
 * each read and written whole: a page is a Process's or a Record's.
 */
const lockPage = (ctx: OperationContext, page: Parameters<typeof onPage>[0]) =>
  lockTx(ctx.tx, "view-tabs", page.process_id ?? page.record_id ?? "");

/** The page a tab is pinned to is one of the Project's Processes, or a Record the caller reads. */
async function requirePage(
  ctx: OperationContext,
  projectId: string,
  page: Parameters<typeof onPage>[0],
) {
  const found = page.process_id
    ? await one(
        ctx.tx,
        sql`SELECT 1 FROM processes WHERE id = ${page.process_id} AND project_id = ${projectId}`,
      )
    : await one(
        ctx.tx,
        // Never the page of a Record an import's Undo archived (eow-c C1).
        sql`SELECT 1 FROM records WHERE id = ${page.record_id ?? null}::uuid AND archived_at IS NULL`,
      );
  if (!found)
    throw notFound(page.process_id ? "That process was not found." : "That record was not found.");
}

const listViewTabs = implement(contracts.listViewTabs, {
  scope: "project",
  async handler(ctx, input) {
    return { items: await pageTabs(ctx, input.project_id, input) };
  },
});

const pinView = implement(contracts.pinView, {
  scope: "project",
  async handler(ctx, input) {
    if (!mayShareViews(ctx, input.project_id)) throw notPermitted(pinRefusal);
    const view = await one<{ is_shared: boolean; target: string }>(
      ctx.tx,
      sql`SELECT is_shared, target FROM views WHERE id = ${input.view_id} AND project_id = ${input.project_id}`,
    );
    if (!view) throw notFound("That view was not found.");
    if (!view.is_shared)
      throw invalid("Share the view with the project before pinning it as a tab.");
    if (view.target !== "cases") throw invalid("Only a view of cases can be pinned as a tab.");
    await requirePage(ctx, input.project_id, input);
    // Under the page's lock, a pin of the same View at once finds this one's tab.
    await lockPage(ctx, input);
    const existing = (await pageTabs(ctx, input.project_id, input)).find(
      (t) => t.view_id === input.view_id,
    );
    if (existing) return existing;
    const process = input.process_id ?? null;
    const record = input.record_id ?? null;
    const row = await one<Row>(
      ctx.tx,
      sql`INSERT INTO view_tabs (id, organization_id, project_id, view_id, source, process_id, record_id, position, created_at, updated_at, created_by_actor_id)
          SELECT ${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${input.view_id}, ${process ? "process" : "record"},
                 ${process}::uuid, ${record}::uuid, COALESCE(max(position) + 1, 0), ${ctx.now}, ${ctx.now}, ${ctx.actor.id}
            FROM view_tabs WHERE project_id = ${input.project_id} AND ${onPage(input)}
          RETURNING ${columns}`,
    );
    return row as Row;
  },
});

const moveViewTab = implement(contracts.moveViewTab, {
  scope: "project",
  async handler(ctx, input) {
    if (!mayShareViews(ctx, input.project_id)) throw notPermitted(pinRefusal);
    const tab = await one<Row>(
      ctx.tx,
      sql`SELECT ${columns} FROM view_tabs WHERE id = ${input.view_tab_id} AND project_id = ${input.project_id}`,
    );
    if (!tab) throw notFound("That tab was not found.");
    await lockPage(ctx, tab);
    const others = (await pageTabs(ctx, input.project_id, tab)).filter((t) => t.id !== tab.id);
    const order = [...others.slice(0, input.position), tab, ...others.slice(input.position)];
    // Every changed position in one statement.
    await ctx.tx.execute(
      sql`UPDATE view_tabs t SET position = n.position
            FROM unnest(${uuidArray(order.map((t) => t.id))}, ${integerArray(order.map((_, i) => i))}) AS n(id, position)
           WHERE t.id = n.id AND t.position <> n.position`,
    );
    return { items: await pageTabs(ctx, input.project_id, tab) };
  },
});

const unpinView = implement(contracts.unpinView, {
  scope: "project",
  async handler(ctx, input) {
    if (!mayShareViews(ctx, input.project_id)) throw notPermitted(pinRefusal);
    const gone = await one(
      ctx.tx,
      sql`DELETE FROM view_tabs WHERE id = ${input.view_tab_id} AND project_id = ${input.project_id} RETURNING id`,
    );
    if (!gone) throw notFound("That tab was not found.");
    return { id: input.view_tab_id, deleted: true as const };
  },
});

/** Removes a View's tabs, before it is made private or deleted, since only a shared View is pinned. */
export const unpinAll = (ctx: OperationContext, viewId: string) =>
  ctx.tx.execute(sql`DELETE FROM view_tabs WHERE view_id = ${viewId}`);

/**
 * Removes the favorites and subscriptions of a View its readers lose: every one when it is
 * deleted, everyone's but its owner's when it is made private. As the System, which may remove
 * another reader's (wave 6).
 */
export const unfollowAll = (ctx: OperationContext, viewId: string, keep: string | null) =>
  asSystem(ctx.tx, scopeOf(ctx), async (sys) => {
    for (const table of [sql`view_favorites`, sql`view_subscriptions`])
      await sys.execute(
        sql`DELETE FROM ${table} WHERE view_id = ${viewId} AND (${keep}::uuid IS NULL OR actor_id <> ${keep}::uuid)`,
      );
  });

export const viewTabOperations = [listViewTabs, pinView, moveViewTab, unpinView];
