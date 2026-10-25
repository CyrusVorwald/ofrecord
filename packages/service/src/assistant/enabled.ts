import { sql } from "drizzle-orm";
import { notPermitted, ServiceError } from "../errors.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";

/**
 * Whether the assistant serves an Organization (ADR 0013, section 2; DECISIONS.md, the setting
 * `assistant_enabled`): the deployment's text adapter is the ceiling, and under it the
 * Organization's own setting, which, unset, is on where OfRecord runs the deployment (dev and SaaS)
 * and off where the customer runs it, as the check ceiling's default is.
 */
export interface AssistantSetting {
  /** The deployment selects a text completion adapter. */
  available: boolean;
  /** The Organization's own choice; null when it made none. */
  setting: boolean | null;
  /** What no choice means here. */
  default: boolean;
  in_force: boolean;
}

export async function assistantSetting(
  tx: Tx,
  deps: Pick<ServiceDeps, "ports" | "defaults">,
  organizationId: string,
): Promise<AssistantSetting> {
  const row = await one<{ assistant_enabled: boolean | null }>(
    tx,
    sql`SELECT assistant_enabled FROM organization_settings WHERE organization_id = ${organizationId}`,
  );
  const available = deps.ports.text !== undefined;
  const setting = row?.assistant_enabled ?? null;
  const fallback = deps.defaults.checks_organization_default === "profile";
  return { available, setting, default: fallback, in_force: available && (setting ?? fallback) };
}

/** The refusal of an assistant operation where the assistant does not serve the Organization. */
export function refuseUnlessServed(s: AssistantSetting): void {
  if (!s.available)
    throw new ServiceError("unavailable", "The assistant is unavailable in this deployment.");
  if (!s.in_force)
    throw new ServiceError(
      "not_permitted",
      "The assistant is off for your organization. An administrator can turn it on in Settings.",
    );
}

/** The refusal of an assistant operation called from anywhere but the person's own page. */
export function refuseOffOwnPage(channel: string): void {
  if (channel !== "web") throw notPermitted("Only you can ask the assistant, in OfRecord.");
}
