import type { CheckEnvironment } from "@ofrecord/engine";
import type { ModelPort } from "@ofrecord/ports";
import { type ChecksCeiling, checksCeilings, type ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * The ceiling on every Check of an Organization (docs/assisted-submission.md, The dial and the
 * ceiling): the lowest of the Organization's, the profile's, and the adapter's.
 */
export interface CeilingInForce {
  ceiling: ChecksCeiling;
  /** As stored; null when unset. */
  organizationSetting: ChecksCeiling | null;
  /** What an unset Organization is at. */
  organizationDefault: ChecksCeiling;
  profile: ChecksCeiling;
  adapter: ChecksCeiling;
}

/** Whether `a` is above `b` in the order `off`, `advise`, `require`, `decide`. */
export const above = (a: ChecksCeiling, b: ChecksCeiling) =>
  checksCeilings.indexOf(a) > checksCeilings.indexOf(b);

export const lowest = (...values: ChecksCeiling[]): ChecksCeiling =>
  checksCeilings[Math.min(...values.map((v) => checksCeilings.indexOf(v)))] ?? "off";

export const highest = (...values: ChecksCeiling[]): ChecksCeiling =>
  checksCeilings[Math.max(...values.map((v) => checksCeilings.indexOf(v)))] ?? "off";

/** `off` without typed decisions, `advise` for a model that reports no confidence, else `decide`. */
const adapterCeiling = (model: ModelPort): ChecksCeiling => {
  if (!model.answer || !model.describe) return "off";
  return model.describe().reportsConfidence ? "decide" : "advise";
};

/** The ceiling in force with the Organization's setting at `organizationSetting`. */
export function ceilingWith(
  organizationSetting: ChecksCeiling | null,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
): CeilingInForce {
  const profile = deps.defaults.checks_ceiling;
  const organizationDefault =
    deps.defaults.checks_organization_default === "profile" ? profile : "off";
  const adapter = adapterCeiling(deps.ports.model);
  return {
    ceiling: lowest(organizationSetting ?? organizationDefault, profile, adapter),
    organizationSetting,
    organizationDefault,
    profile,
    adapter,
  };
}

export async function checksCeilingInForce(
  tx: Tx,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
  organizationId: string,
): Promise<CeilingInForce> {
  const row = await one<{ checks_ceiling: ChecksCeiling | null }>(
    tx,
    sql`SELECT checks_ceiling FROM organization_settings WHERE organization_id = ${organizationId}`,
  );
  return ceilingWith(row?.checks_ceiling ?? null, deps);
}

/**
 * The Requirements a Check may decide now (docs/assisted-submission.md, Deciding): those with a
 * Check whose setting in force is `decide`.
 */
export async function decidingRequirementIds(
  ctx: Pick<OperationContext, "tx" | "defaults" | "ports" | "session">,
  definition: ProcessDefinition,
): Promise<Set<string>> {
  const authored = definition.requirements.filter((r) =>
    r.checks?.some((c) => c.setting === "decide"),
  );
  if (authored.length === 0) return new Set();
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  return new Set(ceiling === "decide" ? authored.map((r) => r.id) : []);
}

/**
 * What verification reads about this deployment's Checks: the lower of the Organization's and the
 * profile's ceiling, and the adapter as it describes itself, or null without one. Each Check's
 * setting now and its figures are the scores' (accuracy.ts).
 */
export async function checkEnvironment(
  tx: Tx,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
  organizationId: string,
): Promise<Pick<CheckEnvironment, "ceiling" | "model">> {
  const inForce = await checksCeilingInForce(tx, deps, organizationId);
  const { answer, describe } = deps.ports.model;
  const model = answer && describe ? describe() : null;
  return {
    ceiling: lowest(inForce.organizationSetting ?? inForce.organizationDefault, inForce.profile),
    model: model && { answerTypes: model.answerTypes, reportsConfidence: model.reportsConfidence },
  };
}
