import type { OperationDefinition } from "@ofrecord/schemas";
import { audit } from "../audit/log.ts";
import { notPermitted } from "../errors.ts";
import type { AppCaller, OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { isSensitive, neverForApps, OWN_VERSION, refusedForApps } from "./manifest.ts";

/**
 * The registry's gate for an App's call (ADR 0014, section 1; docs/api-surface.md, Apps and chat
 * surfaces), before anything is read: no App changes access, settings, or Installations, but to
 * submit its own next version; none takes an act only a person may, or one a person's call would
 * draft, which an App's is refused, since a Draft needs a person to send it; and each acts only
 * within the operations its Installation was granted, a sensitive one only when ticked by name.
 * `decide` and `reconfirm` pass to the engine, which refuses an App a review or approval and any
 * Requirement the Process does not name it on.
 */
function appRefusal(op: OperationDefinition, app: AppCaller): string | null {
  if (op.name === OWN_VERSION) return null;
  if (neverForApps.has(op.name))
    return `${app.name} is an app, and no app changes access, settings, or installations.`;
  // DECISIONS.md, Values the ADRs rely on, ADR 0014: where a person's call would be drafted.
  if (refusedForApps(op)) return `${app.name} cannot do that here. A person can.`;
  if (!app.operations.includes(op.name))
    return `${app.name} was not granted ${op.name}. An administrator can grant it.`;
  return null;
}

/** Refuses an App's call the gate does not let through, with a sentence naming the App. */
export function gateApp(op: OperationDefinition, app: AppCaller | undefined): void {
  if (!app) return;
  const refused = appRefusal(op, app);
  if (refused) throw notPermitted(refused);
}

/**
 * Records the rule that let a sensitive act through: the Scope the administrator ticked by name at
 * install (ADR 0014, section 1), in the act's own transaction.
 */
export async function recordSensitiveAct(
  ctx: OperationContext,
  op: OperationDefinition,
): Promise<void> {
  if (!ctx.app || !isSensitive(op) || op.name === OWN_VERSION) return;
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "installation.scope_used",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "installation",
    subjectId: ctx.app.installationId,
    detail: { operation: op.name, rule: "ticked_at_install" },
  });
}
