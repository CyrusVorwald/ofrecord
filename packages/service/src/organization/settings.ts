import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { above, type CeilingInForce, checksCeilingInForce } from "../checks/ceiling.ts";
import { refused } from "../errors.ts";
import { implement } from "../registry/definition.ts";
import { lockTx } from "../sql.ts";
import { record } from "./admin.ts";

/** The Organization's settings (docs/api-surface.md, Organization): the check ceiling. */
const shown = (c: CeilingInForce) => ({
  checks_ceiling: c.organizationSetting,
  checks_ceiling_default: c.organizationDefault,
  checks_ceiling_profile: c.profile,
  checks_ceiling_in_force: c.ceiling,
});

const getOrganizationSettings = implement(contracts.getOrganizationSettings, {
  scope: "organization",
  handler: async (ctx) =>
    shown(await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId)),
});

const updateOrganizationSettings = implement(contracts.updateOrganizationSettings, {
  scope: "organization",
  async handler(ctx, input) {
    const to = input.checks_ceiling;
    const profile = ctx.defaults.checks_ceiling;
    if (to !== null && above(to, profile)) {
      throw refused({
        code: "checks-ceiling-above-profile",
        message: `This deployment allows check settings up to ${profile}.`,
      });
    }
    const organizationId = ctx.session.organizationId;
    // Serializes changes, so each audit entry names the value it replaced.
    await lockTx(ctx.tx, "organization_settings", organizationId);
    const from = (await checksCeilingInForce(ctx.tx, ctx, organizationId)).organizationSetting;
    if (from !== to) {
      await ctx.tx.execute(
        sql`INSERT INTO organization_settings (id, organization_id, checks_ceiling, created_by_actor_id)
            VALUES (${uuidv7()}, ${organizationId}, ${to}, ${ctx.actor.id})
            ON CONFLICT (organization_id) DO UPDATE SET checks_ceiling = EXCLUDED.checks_ceiling`,
      );
      const detail = { setting: "checks_ceiling", from, to };
      await record(ctx, "settings.changed", "organization", organizationId, detail);
    }
    return shown(await checksCeilingInForce(ctx.tx, ctx, organizationId));
  },
});

export const settingsOperations = [getOrganizationSettings, updateOrganizationSettings];
