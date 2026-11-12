import { historyLabels } from "@ofrecord/engine";
import type { AuditBundle, AuditCase, Channel } from "@ofrecord/schemas";
import { channelName } from "@ofrecord/schemas/channel-words";
import { RequirementCatalog } from "../cases/catalog.ts";

type Actor = { id: string; display_name: string; kind: string };
type ProcessVersion = AuditBundle["process_versions"][number];
type PolicyVersion = AuditBundle["policy_versions"][number];

/**
 * The lookups every renderer of a bundle makes, by id, built once: an Actor's name and kind, a
 * Process version and its name ("Purchase request version 2"), a Policy version, a Requirement's
 * name on a Case, and a channel's name. Each id lookup answers undefined for an id the bundle does
 * not hold; the caller says what the page shows instead.
 */
export interface BundleIndex {
  actorName(id: string | null | undefined): string | undefined;
  actorKind(id: string): string | undefined;
  version(id: string): ProcessVersion | undefined;
  versionName(id: string): string | undefined;
  policyVersion(id: string): PolicyVersion | undefined;
  /**
   * A Requirement's name on a Case: as evaluated at the instant, else as an entry or a Decision
   * named it, else in the definition the Case runs under with the Requirements added to it.
   */
  requirementName(c: AuditCase, id: string): string | undefined;
  /**
   * A channel's name in a Channel cell: a connected client by the name the bundle's `clients` gives
   * it, its slug in words for one it does not hold, and any other channel by the shared table's name.
   */
  channelName(channel: Channel): string;
}

export function bundleIndex(bundle: {
  actors: readonly Actor[];
  process_versions?: readonly ProcessVersion[];
  policy_versions?: readonly PolicyVersion[];
  clients?: readonly { channel: string; name: string }[];
}): BundleIndex {
  const actors = new Map(bundle.actors.map((a) => [a.id, a]));
  const versions = new Map((bundle.process_versions ?? []).map((v) => [v.id, v]));
  const policies = new Map((bundle.policy_versions ?? []).map((p) => [p.id, p]));
  const clients = new Map((bundle.clients ?? []).map((c) => [c.channel, c.name]));
  const requirementNames = new WeakMap<AuditCase, (id: string) => string | undefined>();
  const namerOf = (c: AuditCase) => {
    const known = requirementNames.get(c);
    if (known) return known;
    const asOf = new Map(c.requirements_as_of.map((r) => [r.id, r.name]));
    // The first entry and the first Decision naming each Requirement, as they named it.
    const byEntry = new Map<string, string | null>();
    for (const h of c.history)
      if (h.requirement_id !== null && !byEntry.has(h.requirement_id))
        byEntry.set(h.requirement_id, h.requirement_name ?? null);
    const byDecision = new Map<string, string>();
    for (const d of c.decisions)
      if (!byDecision.has(d.requirement_id))
        byDecision.set(d.requirement_id, d.requirement_name_snapshot);
    const catalog = RequirementCatalog.of(
      versions.get(c.process_version_id)?.definition,
      c.history.flatMap((h) => h.detail.changes),
    );
    const namer = (id: string) =>
      asOf.get(id) ?? byEntry.get(id) ?? byDecision.get(id) ?? catalog.name(id);
    requirementNames.set(c, namer);
    return namer;
  };
  return {
    actorName: (id) => (id ? actors.get(id)?.display_name : undefined),
    actorKind: (id) => actors.get(id)?.kind,
    version: (id) => versions.get(id),
    versionName: (id) => {
      const v = versions.get(id);
      return v ? historyLabels.version(v.process.name, v.version_number) : undefined;
    },
    policyVersion: (id) => policies.get(id),
    requirementName: (c, id) => namerOf(c)(id),
    channelName: (channel) => channelName(channel, clients.get(channel) ?? null),
  };
}
