import type { HistoryChange, HistoryEntryPublic, RequirementStatus } from "@ofrecord/schemas";
import { isWorkable } from "./status.ts";
import { capitalize, joinNames } from "./text.ts";

/**
 * One line of the timeline for a history entry (docs/audit-package.md, PDF section 3): what was done,
 * by whom, on whose behalf, and through which channel, then what the command changed besides. The
 * caller resolves every name from the version in force at the entry, so this module looks nothing up.
 */
export type HistorySentenceEntry = Pick<
  HistoryEntryPublic,
  | "command"
  | "process_version_id"
  | "requirement_id"
  | "decision_id"
  | "attribute_value_id"
  | "actor_id"
  | "on_behalf_of_actor_id"
  | "channel"
  | "reason"
  | "requirement_statuses_after"
  | "milestones_before"
  | "milestones_after"
  | "evidence_ids"
  | "detail"
>;

export interface HistoryNames {
  /** Display names by Actor id. */
  actors: Record<string, string>;
  /** Requirement names by the Requirement's id in the Process definition. */
  requirements: Record<string, string>;
  /** Milestone names by id. */
  milestones: Record<string, string>;
  /** Attribute names by slug. */
  attributes: Record<string, string>;
  /** The Outcome name of each Decision, by Decision id. */
  outcomes: Record<string, string>;
  /** A label for each Evidence item, such as "Quote version 2", by Evidence id. */
  evidence: Record<string, string>;
  /** The Attribute slug and the value as shown, by attribute value id; a null value was cleared. */
  values: Record<string, { attribute: string; value: string | null }>;
  /** "Purchase request version 2", by Process version id. */
  processVersions: Record<string, string>;
}

/** The commands with their own sentence; anything else gets the fallback. */
export const sentenceCommands = [
  "start_case",
  "decide",
  "reconfirm",
  "add_evidence",
  "set_fact",
  "reevaluate",
  "add_requirement",
  "remove_requirement",
  "waive_requirement",
  "reopen_requirement",
  "close_case",
  "reassign",
  "migrate_case",
] as const;

const channels: Record<string, string> = {
  web: " via web",
  email: " via email",
  api: " via the API",
  system: "",
};

const via = (channel: string): string => channels[channel] ?? ` via ${channel}`;

/** Ends a sentence with a full stop unless it already ends with punctuation. */
const stop = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

const actor = (names: HistoryNames, id: string): string => names.actors[id] ?? "Someone";

const requirement = (names: HistoryNames, id: string | null): string =>
  id === null ? "A requirement" : (names.requirements[id] ?? id);

const attribute = (names: HistoryNames, slug: string): string => names.attributes[slug] ?? slug;

/** "Sam Lee", or "Lee Park on behalf of Sam Lee", then the channel. */
function by(entry: HistorySentenceEntry, names: HistoryNames): string {
  const who = actor(names, entry.actor_id);
  const behalf =
    entry.on_behalf_of_actor_id && entry.on_behalf_of_actor_id !== entry.actor_id
      ? ` on behalf of ${actor(names, entry.on_behalf_of_actor_id)}`
      : "";
  return `${who}${behalf}${via(entry.channel)}`;
}

const withReason = (entry: HistorySentenceEntry): string =>
  entry.reason?.trim() ? `, reason: ${entry.reason.trim()}` : "";

function command(entry: HistorySentenceEntry, names: HistoryNames): string {
  const req = requirement(names, entry.requirement_id);
  const who = by(entry, names);
  switch (entry.command) {
    case "start_case":
      return `Case started by ${who}`;
    case "decide": {
      const outcome = entry.decision_id ? names.outcomes[entry.decision_id] : undefined;
      return outcome ? `${req}: ${outcome}, by ${who}` : `${req} decided by ${who}`;
    }
    case "reconfirm":
      return `${req} reconfirmed by ${who}`;
    case "add_evidence": {
      const id = entry.evidence_ids[0];
      const label = (id && names.evidence[id]) || "Evidence";
      const target = entry.requirement_id === null ? "the case" : req;
      return `${label} added to ${target} by ${who}`;
    }
    case "set_fact": {
      const value = entry.attribute_value_id ? names.values[entry.attribute_value_id] : undefined;
      if (value) {
        const name = attribute(names, value.attribute);
        return value.value === null
          ? `${name} cleared by ${who}`
          : `${name} set to ${value.value} by ${who}`;
      }
      const changed = (entry.detail.changed_attributes ?? []).map((a) => attribute(names, a));
      return `${changed.length ? joinNames(changed) : "Case details"} changed by ${who}`;
    }
    case "reevaluate": {
      const changed = (entry.detail.changed_attributes ?? []).map((a) => attribute(names, a));
      return changed.length
        ? `Requirements rechecked after ${joinNames(changed)} changed`
        : "Requirements rechecked after a change to the record";
    }
    case "add_requirement":
      return `${req} added by ${who}${withReason(entry)}`;
    case "remove_requirement":
      return `${req} removed by ${who}${withReason(entry)}`;
    case "waive_requirement":
      return `${req} waived by ${who}${withReason(entry)}`;
    case "reopen_requirement":
      return `${req} reopened by ${who}${withReason(entry)}`;
    case "close_case":
      return `Case closed by ${who}${withReason(entry)}`;
    case "reassign": {
      const ids = entry.detail.reassignment?.actor_ids;
      const to = ids ? joinNames(ids.map((id) => actor(names, id))) : "everyone eligible";
      return `${req} reassigned to ${to} by ${who}`;
    }
    case "migrate_case": {
      const version = names.processVersions[entry.process_version_id] ?? "a new process version";
      return `Case moved to ${version} by ${actor(names, entry.actor_id)}`;
    }
    default:
      return `${capitalize(entry.command.replaceAll("_", " "))} recorded by ${who}`;
  }
}

const ended: Record<string, string> = {
  approved: "Case approved.",
  rejected: "Case rejected.",
  closed: "Case closed.",
};

/**
 * What a command changed besides its own act: Requirements sent back by a Return, Requirements the
 * new version added, removed, or tightened, and the end of the Case. A change that is the command
 * itself (the waiver of a waive, the end of a close) is already the sentence.
 */
function changeClauses(entry: HistorySentenceEntry, names: HistoryNames): string[] {
  const changes: HistoryChange[] = entry.detail.changes;
  const req = (id: string) => requirement(names, id);
  const clauses: string[] = [];
  for (const c of changes) {
    if (c.kind === "returned") clauses.push(`${req(c.requirementId)} sent back for resubmission.`);
  }
  const added = changes.flatMap((c) =>
    c.kind === "added" && c.byMigration ? [req(c.requirementId)] : [],
  );
  if (added.length) clauses.push(`${joinNames(added)} added by the new version.`);
  const removed = changes.flatMap((c) =>
    c.kind === "removed" && c.byMigration ? [req(c.requirementId)] : [],
  );
  if (removed.length) clauses.push(`${joinNames(removed)} removed by the new version.`);
  const migrated = changes.flatMap((c) => (c.kind === "migrated" ? c.requirementIds.map(req) : []));
  if (migrated.length) {
    clauses.push(
      `${joinNames(migrated)} ${migrated.length === 1 ? "asks" : "ask"} more under the new version.`,
    );
  }
  const end = changes.find((c) => c.kind === "ended");
  if (end && entry.command !== "close_case") clauses.push(ended[end.state] ?? "Case ended.");
  return clauses;
}

/** "Legal review: Approve, by Ana Ruiz via web. Case approved." */
export function historySentence(entry: HistorySentenceEntry, names: HistoryNames): string {
  return [stop(command(entry, names)), ...changeClauses(entry, names)].join(" ");
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Where the Case stood after the entry: "Open: Budget review and Legal review. Milestone reached:
 * Submitted. Milestone lost: Approved."
 */
export function historyStateSentence(entry: HistorySentenceEntry, names: HistoryNames): string {
  const open = Object.entries(entry.requirement_statuses_after)
    .filter(([, status]) => isWorkable(status as RequirementStatus))
    .map(([id]) => requirement(names, id))
    .sort(byCodeUnit);
  const milestone = (id: string) => names.milestones[id] ?? id;
  const reached = entry.milestones_after.map(milestone);
  const after = new Set(entry.milestones_after);
  const lost = entry.milestones_before.filter((id) => !after.has(id)).map(milestone);
  const parts = [open.length ? `Open: ${joinNames(open)}.` : "Nothing open."];
  if (reached.length)
    parts.push(
      `${reached.length === 1 ? "Milestone" : "Milestones"} reached: ${joinNames(reached)}.`,
    );
  if (lost.length)
    parts.push(`${lost.length === 1 ? "Milestone" : "Milestones"} lost: ${joinNames(lost)}.`);
  return parts.join(" ");
}
