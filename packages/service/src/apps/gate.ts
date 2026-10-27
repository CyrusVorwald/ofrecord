import { uuidv7 } from "@ofrecord/db/ids";
import type { OperationDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { notPermitted } from "../errors.ts";
import { asSystem } from "../permissions.ts";
import type { AppCaller, OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import {
  ACCESS_REFUSAL,
  floorRefusal,
  neverForApps,
  OWN_VERSION,
  refusedForApps,
} from "./manifest.ts";

/**
 * The registry's hard floor for an App's call (ADR 0014, section 1; docs/api-surface.md, Apps and
 * chat surfaces), before its input is read: no App changes access, settings, or Installations, but
 * to submit its own next version; none takes an act only a person may; and none calls an operation
 * its token does not hold, its Installation's grant or fewer. Everything else, the Organization's
 * rules and modes and the findings about the input, the gateway decides as it does for every
 * outside caller (drafts/gateway.ts). `decide` and `reconfirm` pass to the engine, which refuses an
 * App a review or approval and any Requirement the Process does not name it on.
 */
function appRefusal(op: OperationDefinition, app: AppCaller): string | null {
  if (op.name === OWN_VERSION) return null;
  if (neverForApps.has(op.name) || floorRefusal(op) === ACCESS_REFUSAL)
    return `${app.name} is an app, and no app changes access, settings, or installations.`;
  // DECISIONS.md, Values the ADRs rely on, ADR 0014: where a person's call would be drafted.
  if (refusedForApps(op)) return `${app.name} cannot do that here. A person can.`;
  // A token narrowed below the grant is asked for again, not granted more (static review B16).
  if (!app.operations.includes(op.name))
    return app.granted.includes(op.name)
      ? `This token does not carry ${op.name}. Ask for a token with it, or with no scope named.`
      : `${app.name} was not granted ${op.name}. An administrator can grant it.`;
  return null;
}

/** Refuses an App's call the gate does not let through, with a sentence naming the App. */
export function gateApp(op: OperationDefinition, app: AppCaller | undefined): void {
  if (!app) return;
  const refused = appRefusal(op, app);
  if (refused) throw notPermitted(refused);
}

/** The newest version of the rule that is an Installation's grants, if it has one. */
const grantRuleOf = (tx: Tx, installationId: string) =>
  one<{
    rule_id: string;
    version: number;
    operations: string[];
    channels: string[];
    removed: boolean;
  }>(
    tx,
    sql`SELECT rule_id, version, operations, channels, removed FROM permission_rules
         WHERE installation_id = ${installationId} ORDER BY version DESC LIMIT 1`,
  );

/**
 * The operations an Installation was granted, as its rule holds them: the one store the gateway,
 * a token, and its narrowing read (ADR 0014, section 1). None when it has no live rule.
 */
export async function grantOf(tx: Tx, installationId: string): Promise<string[]> {
  const rule = await grantRuleOf(tx, installationId);
  return rule && !rule.removed ? rule.operations : [];
}

/**
 * Writes an Installation's grants as an Organization permission rule on the App's own channel
 * (ADR 0014, section 1): `act` on each granted operation, a new version only when they change, or
 * a removal when none are left, so one rule engine answers every caller and the record names the
 * version an act went through under.
 */
export async function writeGrantRule(
  ctx: OperationContext,
  installation: { id: string; slug: string; name: string },
  operations: readonly string[],
): Promise<void> {
  const before = await grantRuleOf(ctx.tx, installation.id);
  const channels = [`app:${installation.slug}`];
  const sorted = [...new Set(operations)].sort();
  const removed = sorted.length === 0;
  if (
    before &&
    before.removed === removed &&
    (removed ||
      (before.operations.join(" ") === sorted.join(" ") &&
        before.channels.join(" ") === channels.join(" ")))
  )
    return;
  if (!before && removed) return;
  const ruleId = before?.rule_id ?? uuidv7();
  const version = (before?.version ?? 0) + 1;
  // Written as the System: the rule is OfRecord's record of what an administrator approved, and an
  // App's own version that asks no more (or less) changes it without the App holding `org.manage`,
  // which the rule table's write policy asks of an Organization rule (migration 0090).
  await asSystem(ctx.tx, ctx.session, (sys) =>
    sys.execute(
      sql`INSERT INTO permission_rules (id, organization_id, rule_id, version, layer, project_id, owner_actor_id, effect, name,
          operations, channels, processes, fields, judge_required, examples, removed, installation_id, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${ruleId}, ${version}, 'organization', NULL, NULL, 'act',
          ${`What ${installation.name} was granted`}, ${textArray(removed ? (before?.operations ?? ["*"]) : sorted)},
          ${textArray(channels)}, ${textArray([])}, ${textArray([])}, false, '[]'::jsonb, ${removed}, ${installation.id},
          ${ctx.actor.id})`,
    ),
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: removed ? "permission_rule.removed" : "permission_rule.saved",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "permission_rule",
    subjectId: ruleId,
    detail: { version, layer: "organization", effect: "act", installation_id: installation.id },
  });
}
