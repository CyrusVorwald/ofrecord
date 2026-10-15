import {
  type ChannelKind,
  type ChannelMode,
  channelModes,
  type PermissionEffect,
  permissionEffects,
  type RuleLayer,
  ruleLayers,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import type { StoredMode, StoredRule } from "./rules.ts";

/**
 * The permission rules and modes in force for the caller, read under their session: the
 * Organization's and the Projects' rules, the caller's own, each at its newest version, and each
 * layer's mode for one channel kind (ADR 0013, section 9).
 */

interface RuleRow {
  rule_id: string;
  version: number;
  layer: string;
  project_id: string | null;
  owner_actor_id: string | null;
  effect: string;
  name: string;
  operations: string[] | null;
  channels: string[] | null;
  processes: string[] | null;
  fields: string[] | null;
  judge_required: boolean;
  examples: unknown;
  removed: boolean;
  installation_id: string | null;
  created_at: Date;
  created_by_actor_id: string;
}

const ruleColumns = sql`rule_id, version, layer, project_id, owner_actor_id, effect, name, operations, channels, processes, fields, judge_required, examples, removed, installation_id, created_at, created_by_actor_id`;

/** Each rule's newest version, removed ones included, so a caller can tell a removal. */
export function newestRules(tx: Tx): Promise<RuleRow[]> {
  return rows<RuleRow>(
    tx,
    sql`SELECT DISTINCT ON (rule_id) ${ruleColumns} FROM permission_rules ORDER BY rule_id, version DESC`,
  );
}

const isLayer = (v: string): v is RuleLayer => (ruleLayers as readonly string[]).includes(v);
const isEffect = (v: string): v is PermissionEffect =>
  (permissionEffects as readonly string[]).includes(v);

/**
 * A stored row as the rules read it. One that cannot be read fails closed: it matches nothing when
 * it would allow, and binds everywhere when it drafts or denies (ADR 0013, section 9).
 */
export function storedRule(row: RuleRow): StoredRule {
  const readable =
    isLayer(row.layer) &&
    isEffect(row.effect) &&
    Array.isArray(row.operations) &&
    row.operations.length > 0 &&
    Array.isArray(row.channels) &&
    Array.isArray(row.processes) &&
    Array.isArray(row.fields);
  const effect = isEffect(row.effect) ? row.effect : "deny";
  return {
    ruleId: row.rule_id,
    version: row.version,
    layer: isLayer(row.layer) ? row.layer : "organization",
    projectId: row.project_id,
    effect,
    operations: row.operations ?? [],
    channels: row.channels ?? [],
    processes: row.processes ?? [],
    fields: row.fields ?? [],
    ...(row.installation_id ? { installationId: row.installation_id } : {}),
    ...(readable ? {} : { unreadable: true as const }),
  };
}

export interface ModeRow {
  id: string;
  layer: RuleLayer;
  project_id: string | null;
  owner_actor_id: string | null;
  channel_kind: ChannelKind;
  modes: ChannelMode[];
}

export function modeRows(tx: Tx, kind?: ChannelKind): Promise<ModeRow[]> {
  return rows<ModeRow>(
    tx,
    kind
      ? sql`SELECT id, layer, project_id, owner_actor_id, channel_kind, modes FROM permission_modes WHERE channel_kind = ${kind} ORDER BY layer, project_id NULLS FIRST`
      : sql`SELECT id, layer, project_id, owner_actor_id, channel_kind, modes FROM permission_modes ORDER BY channel_kind, layer, project_id NULLS FIRST`,
  );
}

export const storedMode = (row: ModeRow): StoredMode => ({
  id: row.id,
  layer: row.layer,
  projectId: row.project_id,
  modes: row.modes.filter((m) => (channelModes as readonly string[]).includes(m)),
});

/** What decides the caller's acts on one channel kind. */
export async function policyFor(
  tx: Tx,
  kind: ChannelKind,
): Promise<{ rules: StoredRule[]; modes: StoredMode[] }> {
  const rules = await newestRules(tx);
  const modes = await modeRows(tx, kind);
  return {
    rules: rules.filter((r) => !r.removed).map(storedRule),
    modes: modes.map(storedMode),
  };
}

export type { RuleRow };
