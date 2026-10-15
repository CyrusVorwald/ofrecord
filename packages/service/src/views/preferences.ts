import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListDisplay } from "../cases/list-display.ts";
import { nowEnv } from "../cases/reads.ts";
import { notFound } from "../errors.ts";
import { queryCatalog } from "../query/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * A reader's own display of a list (docs/api-surface.md, Collaboration; wave 6): how they order,
 * group, and show its columns, over the View's default for everyone, as Linear keeps a
 * `ViewPreferences` row per reader per view. Changing it writes only the reader's row, never the
 * View, so a shared View is not changed by a reader's taste; "Set default for everyone" is
 * `update-view`, under the View's own rule. A soft write with no history, theirs alone.
 */

type Row = z.input<typeof contracts.ViewPreferenceRow>;
const columns = sql`view_key, display, insight, updated_at`;

/** A saved View's key names one the caller can read in the Project, else not found. */
async function requireList(ctx: OperationContext, projectId: string, viewKey: string) {
  if (!viewKey.startsWith("view:")) return;
  const view = await one(
    ctx.tx,
    sql`SELECT 1 FROM views WHERE id = ${viewKey.slice(5)}::uuid AND project_id = ${projectId}`,
  );
  if (!view) throw notFound("That view was not found.");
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

const setViewPreference = implement(contracts.setViewPreference, {
  scope: "project",
  async handler(ctx, input) {
    await requireList(ctx, input.project_id, input.view_key);
    // An order or grouping by an Attribute the list cannot keep is refused now, not when read.
    const { sort = "created", direction = "asc", group = "none", ...rest } = input.display;
    const display = { ...rest, sort, direction, group };
    caseListDisplay(
      display,
      nowEnv(ctx),
      await queryCatalog(ctx, { projectId: input.project_id }),
      "check",
    );
    const row = await one<Row>(
      ctx.tx,
      sql`INSERT INTO view_preferences (id, organization_id, project_id, actor_id, view_key, display, created_at, updated_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${ctx.actor.id}, ${input.view_key}, ${jsonb(input.display)}, ${ctx.now}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (organization_id, actor_id, project_id, view_key) DO UPDATE SET display = EXCLUDED.display
          RETURNING ${columns}`,
    );
    return row as Row;
  },
});

const resetViewPreference = implement(contracts.resetViewPreference, {
  scope: "project",
  async handler(ctx, input) {
    await ctx.tx.execute(
      sql`DELETE FROM view_preferences
           WHERE project_id = ${input.project_id} AND actor_id = ${ctx.actor.id} AND view_key = ${input.view_key}`,
    );
    return { view_key: input.view_key, reset: true as const };
  },
});

export const viewPreferenceOperations = [
  listViewPreferences,
  setViewPreference,
  resetViewPreference,
];
