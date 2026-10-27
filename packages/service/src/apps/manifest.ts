import { byCodeUnit, joinNames } from "@ofrecord/engine";
import {
  type AppManifest,
  apiVersions,
  assistantOf,
  contracts as everyContract,
  type OperationDefinition,
} from "@ofrecord/schemas";
import { invalid } from "../errors.ts";

/**
 * What an App may hold, read from its manifest against the registry (ADR 0014, section 1; docs/api-
 * surface.md, Apps and chat surfaces). A Scope names a registry operation or a group; a group grants
 * each of its operations an App may hold. No App changes access or the Organization's settings, nor
 * touches Installations but to submit its own next version; no App takes an act only a person may
 * take, nor one a person's call would draft but a decision, which the engine holds to what the
 * Process names. Sensitive Scopes (tier 2b) are granted only when ticked by name.
 */

const ops = everyContract as readonly OperationDefinition[];
const byName = new Map(ops.map((op) => [op.name, op]));

/** Operations no App holds, whatever it asks: they change access, settings, or Installations. */
export const neverForApps: ReadonlySet<string> = new Set([
  "invite-member",
  "remove-member",
  "grant-role",
  "revoke-role",
  // Inviting several at once and changing a role (wave 7, admin walkthrough).
  "invite-members",
  "change-role",
  "delegate",
  // Wave 7: delegating across projects, renaming the organization, and exporting its members.
  "delegate-across-projects",
  "update-organization",
  "export-members",
  // A person's own name and sessions (wave 7, SA-13).
  "update-my-profile",
  "end-other-sessions",
  // Who may join by email domain (owner, 22 October).
  "add-join-domain",
  "verify-join-domain",
  "remove-join-domain",
  "update-join-role",
  "revoke-delegation",
  "connect-chat-identity",
  "disconnect-chat-identity",
  "allow-oauth-client",
  "revoke-oauth-client",
  "update-organization-settings",
  "update-project-audit-watch",
  "recompute-deadlines",
  "disable-external-participant",
  "install-app",
  "update-installation",
  "uninstall-app",
  // Wave 5: a chat workspace, a person's connection, and the permission rules and modes the
  // gateway reads are access and settings too.
  "add-chat-workspace",
  "remove-chat-workspace",
  "disconnect-connection",
  "save-permission-rule",
  "remove-permission-rule",
  "set-permission-mode",
]);

/**
 * The one Draft operation a person's own pages do not alone call (ADR 0013, sections 4 to 6):
 * sending, editing and auditing one are `ownPagesOnly`, which `floorRefusal` refuses.
 */
const draftOperations: ReadonlySet<string> = new Set(["discard-draft"]);

/** Why an App may not change access, settings, or Installations. */
export const ACCESS_REFUSAL = "no app changes access, settings, or installations";

/** What an App submits for its own Installation, and nothing else of the Installation operations. */
export const OWN_VERSION = "submit-app-version";

/**
 * The floor read from the contracts, so a new operation is refused by its tags and not by
 * remembering a list (quality H-5): one tagged `access` changes who may do what, and one that is
 * `ownPagesOnly` only a person's own session calls, so an outside client is refused it.
 */
export function floorRefusal(op: OperationDefinition): string | null {
  if (op.name === OWN_VERSION) return null;
  if (op.sensitive?.includes("access")) return ACCESS_REFUSAL;
  if (op.ownPagesOnly) return "only a person can, in OfRecord";
  return null;
}

/**
 * Why an App may not hold `op`, or null: it is one no App holds, or one only a person takes or a
 * person's call would draft. `decide` and `reconfirm` it may hold, since the engine refuses an App
 * a review or approval and any Requirement the Process does not name it on.
 */
export function refusedForApps(op: OperationDefinition): string | null {
  const floor = floorRefusal(op);
  if (floor) return floor;
  if (neverForApps.has(op.name)) return ACCESS_REFUSAL;
  if (draftOperations.has(op.name)) return "only a person can";
  if (op.tierByRequirementKind) return null;
  const mode = assistantOf(op);
  if (mode === "person" || (mode === "draft" && op.tier > 2)) return "only a person can";
  // An App Actor holds permissions in its Projects alone, so an operation that needs one across
  // the Organization would always fail for it; it is refused when asked for (static review B12).
  if (op.permissions.some((p) => !p.startsWith("project.")))
    return "it needs a permission across the organization, which no app holds";
  return null;
}

/** Whether `op` is sensitive (tier 2b): granted to an App only when ticked by name. */
const isSensitive = (op: OperationDefinition): boolean =>
  op.tier === 2 && assistantOf(op) === "draft";

/** One Scope as resolved: what it asked, the operations it grants, and whether it is sensitive. */
export interface ResolvedScope {
  operation: string | null;
  group: string | null;
  purpose: string;
  operations: string[];
  sensitive: boolean;
}

const sentence = (name: string, what: string) => `${name} asks for ${what}`;

/** A Scope's operations: the one it names, refused when no App may hold it, or its group's that an App may. */
function scopeOperations(manifest: AppManifest, scope: AppManifest["scopes"][number]): string[] {
  if (scope.operation !== undefined) {
    const op = byName.get(scope.operation);
    if (!op)
      throw invalid(
        `${sentence(manifest.name, scope.operation)}, which this deployment does not have.`,
      );
    const why = refusedForApps(op);
    if (why) throw invalid(`${sentence(manifest.name, scope.operation)}, but ${why}.`);
    return [op.name];
  }
  const group = ops.filter((op) => op.group === scope.group);
  if (!group.length)
    throw invalid(
      `${sentence(manifest.name, `the group ${scope.group}`)}, which this deployment does not have.`,
    );
  return group.filter((op) => refusedForApps(op) === null).map((op) => op.name);
}

/** Each Scope with its operations, and whether it is sensitive: any of its operations is. */
export function resolveScopes(manifest: AppManifest): ResolvedScope[] {
  return manifest.scopes.map((scope) => {
    const operations = scopeOperations(manifest, scope);
    return {
      operation: scope.operation ?? null,
      group: scope.group ?? null,
      purpose: scope.purpose,
      operations,
      sensitive: operations.some((name) => isSensitive(byName.get(name) as OperationDefinition)),
    };
  });
}

/**
 * What a granted operation brings with it, on what the App made alone: subscribing a webhook, the
 * REST Hook pair's unsubscribe and the rest of managing its own (ADR 0014, section 2); starting a
 * Case, ending the callback it named there.
 */
const companions: Record<string, readonly string[]> = {
  "create-webhook": [
    "list-webhooks",
    "get-webhook",
    "update-webhook",
    "delete-webhook",
    "rotate-webhook-secret",
    "list-webhook-deliveries",
    "redeliver-webhook",
    "ping-webhook",
  ],
  "start-case": ["cancel-case-callback"],
};

/**
 * The operations an Installation holds: every operation of its Scopes but the sensitive ones not
 * ticked, a ticked sensitive operation counted by its own name, with what each brings with it.
 */
export function grantedOperations(
  scopes: readonly ResolvedScope[],
  ticked: readonly string[],
): string[] {
  const out = new Set<string>();
  for (const scope of scopes)
    for (const name of scope.operations) {
      const op = byName.get(name) as OperationDefinition;
      if (!isSensitive(op) || ticked.includes(name)) out.add(name);
    }
  for (const name of [...out]) for (const more of companions[name] ?? []) out.add(more);
  return [...out].sort();
}

/** The sensitive operations a manifest asks for, by name. */
export const sensitiveOperations = (scopes: readonly ResolvedScope[]): string[] =>
  [
    ...new Set(
      scopes.flatMap((s) =>
        s.operations.filter((name) => isSensitive(byName.get(name) as OperationDefinition)),
      ),
    ),
  ].sort();

/**
 * The permissions an App Actor holds in each of its Projects: reading the Project, every Case
 * there when a Scope reads Cases, and what each granted operation declares, with what the engine's commands rest on: completing an
 * Assignment to decide, and writing to start a Case, add Evidence, or set a fact.
 */
export function impliedPermissions(granted: readonly string[]): string[] {
  const out = new Set(["project.read"]);
  // Every Case of its Projects only when a Scope reads Cases; else those it started or is asked on,
  // so what its webhooks hear is what it was granted to read (static review B4).
  if (
    granted.some((name) => byName.get(name)?.group === "cases" && byName.get(name)?.kind === "read")
  )
    out.add("project.cases.read_all");
  for (const name of granted) {
    const op = byName.get(name);
    for (const p of op?.permissions ?? []) if (p.startsWith("project.")) out.add(p);
    if (name === "decide" || name === "reconfirm") out.add("project.assignments.complete");
    if (["start-case", "add-evidence", "set-fact"].includes(name)) out.add("project.write");
  }
  return [...out].sort();
}

/**
 * Refuses a manifest the deployment cannot serve (ADR 0015, section 9), in one sentence naming
 * what is missing: "Expense sync needs `list-assignments` and API version 2027-03-31 or later.
 * This deployment serves API versions up to 2026-10-21."
 */
export function checkRequirements(manifest: AppManifest, features: Record<string, boolean>): void {
  const served = apiVersions.map((v) => v.version);
  const newest = served.at(-1) as string;
  const missing = [
    ...(manifest.requires?.operations ?? [])
      .filter((name) => !byName.has(name))
      .map((name) => `\`${name}\``),
    ...(manifest.requires?.features ?? [])
      .filter((name) => features[name] !== true)
      .map((name) => `the feature ${name}`),
  ];
  // A version past the newest served needs a later deployment; any other unserved one, older or
  // between two served, no deployment of this line meets (quality H-11).
  const version = served.includes(manifest.api_version as (typeof served)[number])
    ? []
    : [
        byCodeUnit(manifest.api_version, newest) > 0
          ? `API version ${manifest.api_version} or later`
          : `API version ${manifest.api_version}, which this deployment does not serve`,
      ];
  const needs = [...missing, ...version];
  if (!needs.length) return;
  throw invalid(
    `${manifest.name} needs ${joinNames(needs)}. This deployment serves API versions up to ${newest}.`,
  );
}

/** What a newer manifest asks for beyond an older one: Scopes, by their operations, and hosts. */
export function growth(
  before: AppManifest,
  after: AppManifest,
): { scopes: ResolvedScope[]; hosts: { host: string; purpose: string }[] } {
  const held = new Set(resolveScopes(before).flatMap((s) => s.operations));
  const hosts = new Set((before.hosts ?? []).map((h) => h.host));
  return {
    scopes: resolveScopes(after).filter((s) => s.operations.some((name) => !held.has(name))),
    hosts: (after.hosts ?? []).filter((h) => !hosts.has(h.host)),
  };
}
