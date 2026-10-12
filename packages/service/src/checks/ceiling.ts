import type { CheckEnvironment } from "@ofrecord/engine";
import type { ModelPort } from "@ofrecord/ports";
import { type ChecksCeiling, checksCeilings, type ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * The ceiling on every Check of an Organization (docs/assisted-submission.md, The dial and the
 * ceiling): the lowest of the Organization's, the profile's, and the adapter's. A raise of what the
 * profile and the adapter offer reaches an Organization only in the transaction that tells it
 * (ceiling-seen.ts), so until then it counts at the value the Organization was last told of.
 */
export interface CeilingInForce {
  ceiling: ChecksCeiling;
  /** As stored; null when unset. */
  organizationSetting: ChecksCeiling | null;
  /** What an unset Organization is at. */
  organizationDefault: ChecksCeiling;
  /** The profile's, as it is. */
  profile: ChecksCeiling;
  /** What the Organization, the profile, and the value the Organization was last told of allow. */
  allowed: ChecksCeiling;
}

/** Whether `a` is above `b` in the order `off`, `advise`, `require`, `decide`. */
export const above = (a: ChecksCeiling, b: ChecksCeiling) =>
  checksCeilings.indexOf(a) > checksCeilings.indexOf(b);

export const lowest = (...values: ChecksCeiling[]): ChecksCeiling =>
  checksCeilings[Math.min(...values.map((v) => checksCeilings.indexOf(v)))] ?? "off";

export const highest = (...values: ChecksCeiling[]): ChecksCeiling =>
  checksCeilings[Math.max(...values.map((v) => checksCeilings.indexOf(v)))] ?? "off";

/** What the typed-decision adapter describes of itself, or null where it makes no typed decisions. */
export const describedModel = (model: ModelPort) =>
  model.answer && model.describe ? model.describe() : null;

/** `off` without typed decisions, `advise` for a model that reports no confidence, else `decide`. */
const adapterCeiling = (model: ModelPort): ChecksCeiling => {
  const described = describedModel(model);
  return !described ? "off" : described.reportsConfidence ? "decide" : "advise";
};

/** The lower of the profile's ceiling and the adapter's: what an Organization is told of. */
export const offeredCeiling = (deps: Pick<ServiceDeps, "defaults" | "ports">) =>
  lowest(deps.defaults.checks_ceiling, adapterCeiling(deps.ports.model));

/** An Organization's stored settings, each null when unset or never recorded. */
interface StoredSettings {
  checks_ceiling: ChecksCeiling | null;
  /** The offered ceiling it was last told of; null, never recorded, counts as the offered one. */
  profile_ceiling_seen: ChecksCeiling | null;
}

/** An Organization's stored settings, read in `tx`. */
export const storedSettings = (tx: Tx, organizationId: string) =>
  one<StoredSettings>(
    tx,
    sql`SELECT checks_ceiling, profile_ceiling_seen FROM organization_settings WHERE organization_id = ${organizationId}`,
  );

export async function checksCeilingInForce(
  tx: Tx,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
  organizationId: string,
): Promise<CeilingInForce> {
  const stored = await storedSettings(tx, organizationId);
  const profile = deps.defaults.checks_ceiling;
  const organizationSetting = stored?.checks_ceiling ?? null;
  const organizationDefault =
    deps.defaults.checks_organization_default === "profile" ? profile : "off";
  const told = stored?.profile_ceiling_seen ?? offeredCeiling(deps);
  const allowed = lowest(organizationSetting ?? organizationDefault, profile, told);
  const ceiling = lowest(allowed, adapterCeiling(deps.ports.model));
  return { ceiling, organizationSetting, organizationDefault, profile, allowed };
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
 * What verification reads about this deployment's Checks: what the Organization and the profile
 * allow, and the adapter as it describes itself, or null without one. Each Check's setting now and
 * its figures are the scores' (accuracy.ts).
 */
export async function checkEnvironment(
  tx: Tx,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
  organizationId: string,
): Promise<Pick<CheckEnvironment, "ceiling" | "model">> {
  const inForce = await checksCeilingInForce(tx, deps, organizationId);
  const model = describedModel(deps.ports.model);
  return {
    ceiling: inForce.allowed,
    model: model && { answerTypes: model.answerTypes, reportsConfidence: model.reportsConfidence },
  };
}
