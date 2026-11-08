import { uuidv7 } from "@ofrecord/db/ids";
import type { QueryFilter } from "@ofrecord/schemas/case-query";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { parseViewKey } from "@ofrecord/schemas/view-keys";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListDisplay, recordListDisplay } from "../cases/list-display.ts";
import { nowEnv } from "../cases/reads.ts";
import { notFound } from "../errors.ts";
import { EVENTS_CHANNEL, type EventNotification } from "../events.ts";
import { checkedFilter, type QueryPlace, queryCatalog } from "../query/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { viewScope } from "./index.ts";

/**
 * A reader's own display of a list, and the filter they last used on it (docs/api-surface.md,
 * Collaboration; wave 6): how they order, group, and show its columns, over the View's default
 * for everyone, as Linear keeps a `ViewPreferences` row per reader per view, and the filter its
 * plain address brings back, as Linear remembers a view's last filter. Changing either writes only
 * the reader's row, never the View, so a shared View is not changed by a reader's taste; "Set
 * default for everyone" is `update-view`, under the View's own rule. A soft write with no history,
 * theirs alone, which their other open pages hear at once.
 */

type Row = z.input<typeof contracts.ViewPreferenceRow>;
const columns = sql`view_key, display, filter, insight, updated_at`;

/**
 * Where a list's filter looks: a saved View's, which the caller can read in the Project, else not
 * found; a built-in list is the Project's Cases.
 */
async function placeOf(
  ctx: OperationContext,
  projectId: string,
  viewKey: string,
): Promise<{ subject: "cases" | "records"; place: QueryPlace }> {
  const cases = { subject: "cases" as const, place: { projectId } };
  // The contract holds the key to its forms, an id in lower case, so every key it lets through parses.
  const key = parseViewKey(viewKey);
  if (!key) throw notFound("That view was not found.");
  if (key.kind === "builtin") return cases;
  if (key.kind === "records") {
    // All of an Object's Records: one the Project reads, its own or the Organization's.
    const objectId = key.id;
    const object = await one(
      ctx.tx,
      sql`SELECT 1 FROM objects WHERE id = ${objectId}::uuid AND (project_id IS NULL OR project_id = ${projectId})`,
    );
    if (!object) throw notFound("That object was not found.");
    return { subject: "records", place: { objectId } };
  }
  const view = await one<{ target: string; object_id: string | null }>(
    ctx.tx,
    sql`SELECT target, object_id FROM views WHERE id = ${key.id}::uuid AND project_id = ${projectId}`,
  );
  if (!view) throw notFound("That view was not found.");
  const scope = viewScope(projectId, view);
  return scope.target === "records"
    ? { subject: "records", place: { objectId: scope.objectId } }
    : cases;
}

/** Tells the reader's own streams their preference of a list changed, on commit. */
async function tellReader(ctx: OperationContext, projectId: string, viewKey: string) {
  const notice: EventNotification = {
    organization_id: ctx.session.organizationId,
    view_preference: { actor_id: ctx.actor.id, project_id: projectId, view_key: viewKey },
  };
  await ctx.tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notice)})`);
}

const listViewPreferences = implement(contracts.listViewPreferences, {
  scope: "project",
  async handler(ctx, input) {
    const items = await rows<Row>(
      ctx.tx,
      sql`SELECT ${columns} FROM view_preferences
           WHERE project_id = ${input.project_id} AND actor_id = ${ctx.actor.id} ORDER BY view_key`,
    );
    return { items };
  },
});

/** A display as stored, an order or grouping by an Attribute the list cannot keep refused now. */
async function checkedDisplay(
  ctx: OperationContext,
  projectId: string,
  display: NonNullable<z.infer<typeof contracts.setViewPreference.input>["display"]>,
  list: { subject: "cases" | "records"; place: QueryPlace },
) {
  if (list.subject === "records") {
    recordListDisplay(display, await queryCatalog(ctx, list.place), nowEnv(ctx), ["display"]);
    return display;
  }
  const { sort = "created", direction = "asc", group = "none", ...rest } = display;
  caseListDisplay(
    { ...rest, sort, direction, group },
    nowEnv(ctx),
    await queryCatalog(ctx, { projectId }),
    "check",
  );
  return display;
}

const setViewPreference = implement(contracts.setViewPreference, {
  scope: "project",
  async handler(ctx, input) {
    const { subject, place } = await placeOf(ctx, input.project_id, input.view_key);
    const display = input.display
      ? await checkedDisplay(ctx, input.project_id, input.display, { subject, place })
      : undefined;
    // The filter as the list's own would be checked, its Attributes named by id.
    const filter: QueryFilter | null | undefined = input.filter
      ? (await checkedFilter(ctx, { subject, place, filter: input.filter, path: ["filter"] }))
          .filter
      : input.filter;
    const row = await one<Row>(
      ctx.tx,
      sql`INSERT INTO view_preferences (id, organization_id, project_id, actor_id, view_key, display, filter, insight, created_at, updated_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${ctx.actor.id}, ${input.view_key},
                  ${jsonb(display ?? {})}, ${filter ? jsonb(filter) : null}::jsonb, ${input.insight ? jsonb(input.insight) : null}::jsonb,
                  ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (organization_id, actor_id, project_id, view_key) DO UPDATE
            SET display = ${display === undefined ? sql`view_preferences.display` : sql`EXCLUDED.display`},
                filter = ${filter === undefined ? sql`view_preferences.filter` : sql`EXCLUDED.filter`},
                insight = ${input.insight === undefined ? sql`view_preferences.insight` : sql`EXCLUDED.insight`}
          RETURNING ${columns}`,
    );
    await tellReader(ctx, input.project_id, input.view_key);
    return row as Row;
  },
});

const resetViewPreference = implement(contracts.resetViewPreference, {
  scope: "project",
  async handler(ctx, input) {
    const mine = sql`project_id = ${input.project_id} AND actor_id = ${ctx.actor.id} AND view_key = ${input.view_key}`;
    // The display goes back to the View's; a remembered filter stays until the reader clears it.
    await ctx.tx.execute(
      sql`UPDATE view_preferences SET display = '{}'::jsonb WHERE ${mine} AND (filter IS NOT NULL OR insight IS NOT NULL)`,
    );
    await ctx.tx.execute(
      sql`DELETE FROM view_preferences WHERE ${mine} AND filter IS NULL AND insight IS NULL`,
    );
    await tellReader(ctx, input.project_id, input.view_key);
    return { view_key: input.view_key, reset: true as const };
  },
});

export const viewPreferenceOperations = [
  listViewPreferences,
  setViewPreference,
  resetViewPreference,
];
