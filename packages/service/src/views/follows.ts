import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { conditionsOf } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { queryCatalog } from "../query/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { loadView } from "./index.ts";
import { viewFilter } from "./judge.ts";

/**
 * A reader's favourite Views and subscriptions to Views (docs/api-surface.md, Collaboration; wave
 * 6), as Linear's `Favorite` and `NotificationSubscription`: favourites listed in the sidebar
 * across Projects, in their order; a subscription that tells the reader's Inbox when a case newly
 * matches (judge.ts). Each is the reader's alone, soft, of a View they read.
 */

type Favourite = z.input<typeof contracts.ViewFavouriteRow>;

const favouriteColumns = sql`f.view_id, f.project_id, p.slug AS project_slug, p.name AS project_name,
  v.name, v.target, v.object_id, o.slug AS object_slug, f.position, f.folder`;
const favourites = sql`view_favourites f JOIN views v ON v.id = f.view_id JOIN projects p ON p.id = f.project_id
  LEFT JOIN objects o ON o.id = v.object_id`;

const listFavouriteViews = implement(contracts.listFavouriteViews, {
  scope: "handler",
  async handler(ctx) {
    const items = await rows<Favourite>(
      ctx.tx,
      sql`SELECT ${favouriteColumns} FROM ${favourites}
           WHERE f.actor_id = ${ctx.actor.id} ORDER BY f.position, f.created_at, f.id`,
    );
    return { items };
  },
});

async function favouriteOf(ctx: OperationContext, viewId: string) {
  return one<Favourite>(
    ctx.tx,
    sql`SELECT ${favouriteColumns} FROM ${favourites}
         WHERE f.actor_id = ${ctx.actor.id} AND f.view_id = ${viewId}`,
  );
}

const favouriteView = implement(contracts.favouriteView, {
  scope: "project",
  async handler(ctx, input) {
    // A View the reader cannot read is not found.
    await loadView(ctx, input.project_id, input.view_id);
    await ctx.tx.execute(
      sql`INSERT INTO view_favourites (id, organization_id, project_id, actor_id, view_id, position, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${ctx.actor.id}, ${input.view_id},
                  (SELECT COALESCE(max(position) + 1, 0) FROM view_favourites WHERE actor_id = ${ctx.actor.id}), ${ctx.actor.id})
          ON CONFLICT (organization_id, actor_id, view_id) DO NOTHING`,
    );
    return (await favouriteOf(ctx, input.view_id)) as Favourite;
  },
});

const unfavouriteView = implement(contracts.unfavouriteView, {
  scope: "project",
  async handler(ctx, input) {
    await ctx.tx.execute(
      sql`DELETE FROM view_favourites WHERE actor_id = ${ctx.actor.id} AND view_id = ${input.view_id}`,
    );
    return { view_id: input.view_id, favourite: false as const };
  },
});

type Subscription = z.input<typeof contracts.ViewSubscriptionRow>;
const subscriptionColumns = sql`view_id, project_id, status_changes, created_at`;

const listViewSubscriptions = implement(contracts.listViewSubscriptions, {
  scope: "project",
  async handler(ctx, input) {
    const items = await rows<Subscription>(
      ctx.tx,
      sql`SELECT ${subscriptionColumns} FROM view_subscriptions
           WHERE project_id = ${input.project_id} AND actor_id = ${ctx.actor.id} ORDER BY created_at, id`,
    );
    return { items };
  },
});

/** Refuses a View no subscription can judge: of Records, or naming a field known only now. */
async function judgeable(
  ctx: OperationContext,
  projectId: string,
  view: Awaited<ReturnType<typeof loadView>>,
) {
  if (view.target !== "cases") throw invalid("Only a view of cases can be subscribed to.");
  const catalog = await queryCatalog(ctx, { projectId });
  const filter = viewFilter({ ...view, definition_schema_version: 2 });
  for (const c of conditionsOf(filter)) {
    const field = catalog.fieldOf("cases", c.field);
    if (field && field !== "ambiguous" && field.now_only)
      throw invalid(
        `${field.name} is known only now, so a subscription cannot tell when a case newly matches.`,
      );
  }
}

const subscribeView = implement(contracts.subscribeView, {
  scope: "project",
  async handler(ctx, input) {
    const view = await loadView(ctx, input.project_id, input.view_id);
    await judgeable(ctx, input.project_id, view);
    await ctx.tx.execute(
      sql`INSERT INTO view_subscriptions (id, organization_id, project_id, actor_id, view_id, status_changes, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${ctx.actor.id}, ${input.view_id}, ${input.status_changes}, ${ctx.actor.id})
          ON CONFLICT (organization_id, actor_id, view_id)
          DO UPDATE SET status_changes = EXCLUDED.status_changes
          WHERE view_subscriptions.status_changes IS DISTINCT FROM EXCLUDED.status_changes`,
    );
    return (await one<Subscription>(
      ctx.tx,
      sql`SELECT ${subscriptionColumns} FROM view_subscriptions
           WHERE actor_id = ${ctx.actor.id} AND view_id = ${input.view_id}`,
    )) as Subscription;
  },
});

const unsubscribeView = implement(contracts.unsubscribeView, {
  scope: "project",
  async handler(ctx, input) {
    await ctx.tx.execute(
      sql`DELETE FROM view_subscriptions WHERE actor_id = ${ctx.actor.id} AND view_id = ${input.view_id}`,
    );
    return { view_id: input.view_id, subscribed: false as const };
  },
});

/** Files a favourite in a folder, or out of one; a folder is the name its favourites share. */
const fileFavouriteView = implement(contracts.fileFavouriteView, {
  scope: "project",
  async handler(ctx, input) {
    const filed = await favouriteOf(ctx, input.view_id);
    if (!filed) throw notFound("That view is not among your favourites.");
    await ctx.tx.execute(
      sql`UPDATE view_favourites SET folder = ${input.folder}
           WHERE actor_id = ${ctx.actor.id} AND view_id = ${input.view_id}
             AND folder IS DISTINCT FROM ${input.folder}`,
    );
    return (await favouriteOf(ctx, input.view_id)) as Favourite;
  },
});

/** Renames a folder: its favourites move to the new name, joining one of that name. */
const renameFavouriteFolder = implement(contracts.renameFavouriteFolder, {
  scope: "handler",
  async handler(ctx, input) {
    const moved = await rows<{ view_id: string }>(
      ctx.tx,
      sql`UPDATE view_favourites SET folder = ${input.to}
           WHERE actor_id = ${ctx.actor.id} AND folder = ${input.from} AND folder <> ${input.to}
           RETURNING view_id`,
    );
    return { folder: input.to, moved: moved.length };
  },
});

export const viewFollowOperations = [
  listFavouriteViews,
  favouriteView,
  unfavouriteView,
  fileFavouriteView,
  renameFavouriteFolder,
  listViewSubscriptions,
  subscribeView,
  unsubscribeView,
];
