import type {
  FinalState,
  HistoryChange,
  HistoryCommand,
  HistoryEntryPublic,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import { actorName, attributeName, nameOrId } from "./evaluate/names.ts";
import { milestoneDelta } from "./milestones.ts";
import { isWorkable } from "./status.ts";
import { byCodeUnit, capitalize, joinNames } from "./text.ts";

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
  | "milestones_before"
  | "milestones_after"
  | "open_requirements_after"
  | "milestone_names_after"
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

/** The name fields a history entry carries beside its ids (docs/audit-package.md, JSON). */
export type HistoryNameFields = Pick<
  HistoryEntryPublic,
  "requirement_name" | "open_requirements_after" | "milestone_names_after"
>;

/**
 * The name fields of one entry, as the version in force at it named them: the Requirement's name, the
 * Requirements someone could act on after it (sorted by code unit), and the Milestones reached after
 * it. A Requirement the definition does not know is named by the spec the Case added it with.
 */
export function historyNameFields(
  definition: ProcessDefinition,
  addedSpecs: ReadonlyMap<string, Requirement>,
  entry: Pick<
    HistoryEntryPublic,
    "requirement_id" | "requirement_statuses_after" | "milestones_after"
  >,
): HistoryNameFields {
  const requirementName = (id: string): string =>
    definition.requirements.find((r) => r.id === id)?.name ?? addedSpecs.get(id)?.name ?? id;
  const milestoneName = (id: string): string =>
    definition.milestones.find((m) => m.id === id)?.name ?? id;
  return {
    requirement_name: entry.requirement_id === null ? null : requirementName(entry.requirement_id),
    open_requirements_after: Object.entries(entry.requirement_statuses_after)
      .filter(([, status]) => isWorkable(status))
      .map(([id]) => requirementName(id))
      .sort(byCodeUnit),
    milestone_names_after: entry.milestones_after.map(milestoneName),
  };
}

const channels: Record<string, string> = {
  web: " via web",
  email: " via email",
  api: " via the API",
  system: "",
};

const via = (channel: string): string => channels[channel] ?? ` via ${channel}`;

/** Ends a sentence with a full stop unless it already ends with punctuation. */
const stop = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

const requirement = (names: HistoryNames, id: string | null): string =>
  id === null ? "A requirement" : nameOrId(names.requirements, id);

/** "Sam Lee", or "Lee Park on behalf of Sam Lee", then the channel. */
function by(entry: HistorySentenceEntry, names: HistoryNames): string {
  const who = actorName(names.actors, entry.actor_id);
  const behalf =
    entry.on_behalf_of_actor_id && entry.on_behalf_of_actor_id !== entry.actor_id
      ? ` on behalf of ${actorName(names.actors, entry.on_behalf_of_actor_id)}`
      : "";
  return `${who}${behalf}${via(entry.channel)}`;
}

const withReason = (entry: HistorySentenceEntry): string =>
  entry.reason?.trim() ? `, reason: ${entry.reason.trim()}` : "";

const changedAttributes = (entry: HistorySentenceEntry, names: HistoryNames): string[] =>
  (entry.detail.changed_attributes ?? []).map((a) => attributeName(names.attributes, a));

type Sentence = (entry: HistorySentenceEntry, names: HistoryNames, who: string) => string;

/** The sentence of each command that has one; `who` is the Actor, on whose behalf, and the channel. */
const sentences: Partial<Record<HistoryCommand, Sentence>> = {
  start_case: (_entry, _names, who) => `Case started by ${who}`,
  decide: (entry, names, who) => {
    const req = requirement(names, entry.requirement_id);
    const outcome = entry.decision_id ? names.outcomes[entry.decision_id] : undefined;
    return outcome ? `${req}: ${outcome}, by ${who}` : `${req} decided by ${who}`;
  },
  reconfirm: (entry, names, who) =>
    `${requirement(names, entry.requirement_id)} reconfirmed by ${who}`,
  add_evidence: (entry, names, who) => {
    const id = entry.evidence_ids[0];
    const label = (id && names.evidence[id]) || "Evidence";
    const target =
      entry.requirement_id === null ? "the case" : requirement(names, entry.requirement_id);
    return `${label} added to ${target} by ${who}`;
  },
  set_fact: (entry, names, who) => {
    const value = entry.attribute_value_id ? names.values[entry.attribute_value_id] : undefined;
    if (value) {
      const name = attributeName(names.attributes, value.attribute);
      return value.value === null
        ? `${name} cleared by ${who}`
        : `${name} set to ${value.value} by ${who}`;
    }
    const changed = changedAttributes(entry, names);
    return `${changed.length ? joinNames(changed) : "Case details"} changed by ${who}`;
  },
  reevaluate: (entry, names) => {
    const changed = changedAttributes(entry, names);
    return changed.length
      ? `Requirements rechecked after ${joinNames(changed)} changed`
      : "Requirements rechecked after a change to the record";
  },
  add_requirement: (entry, names, who) =>
    `${requirement(names, entry.requirement_id)} added by ${who}${withReason(entry)}`,
  remove_requirement: (entry, names, who) =>
    `${requirement(names, entry.requirement_id)} removed by ${who}${withReason(entry)}`,
  waive_requirement: (entry, names, who) =>
    `${requirement(names, entry.requirement_id)} waived by ${who}${withReason(entry)}`,
  reopen_requirement: (entry, names, who) =>
    `${requirement(names, entry.requirement_id)} reopened by ${who}${withReason(entry)}`,
  close_case: (entry, _names, who) => `Case closed by ${who}${withReason(entry)}`,
  reassign: (entry, names, who) => {
    const ids = entry.detail.reassignment?.actor_ids;
    const to = ids ? joinNames(ids.map((id) => actorName(names.actors, id))) : "everyone eligible";
    return `${requirement(names, entry.requirement_id)} reassigned to ${to} by ${who}`;
  },
  migrate_case: (entry, names) => {
    const version = names.processVersions[entry.process_version_id] ?? "a new process version";
    return `Case moved to ${version} by ${actorName(names.actors, entry.actor_id)}`;
  },
};

/** The commands with their own sentence; anything else gets the fallback. */
export const sentenceCommands = Object.keys(sentences) as HistoryCommand[];

function command(entry: HistorySentenceEntry, names: HistoryNames): string {
  const who = by(entry, names);
  const sentence = sentences[entry.command];
  return sentence
    ? sentence(entry, names, who)
    : `${capitalize(entry.command.replaceAll("_", " "))} recorded by ${who}`;
}

const ended: Record<FinalState, string> = {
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
  if (end && entry.command !== "close_case") clauses.push(ended[end.state]);
  return clauses;
}

/** "Legal review: Approve, by Ana Ruiz via web. Case approved." */
export function historySentence(entry: HistorySentenceEntry, names: HistoryNames): string {
  return [stop(command(entry, names)), ...changeClauses(entry, names)].join(" ");
}

/**
 * Where the Case stood after the entry: "Open: Budget review and Legal review. Milestone reached:
 * Submitted. Milestone lost: Approved." The open Requirements and the Milestones reached are the
 * entry's own name fields; a lost Milestone is named from `names`.
 */
export function historyStateSentence(entry: HistorySentenceEntry, names: HistoryNames): string {
  const open = entry.open_requirements_after;
  const reached = entry.milestone_names_after;
  const lost = milestoneDelta(entry.milestones_before, entry.milestones_after).lost.map((id) =>
    nameOrId(names.milestones, id),
  );
  const parts = [open.length ? `Open: ${joinNames(open)}.` : "Nothing open."];
  if (reached.length)
    parts.push(
      `${reached.length === 1 ? "Milestone" : "Milestones"} reached: ${joinNames(reached)}.`,
    );
  if (lost.length)
    parts.push(`${lost.length === 1 ? "Milestone" : "Milestones"} lost: ${joinNames(lost)}.`);
  return parts.join(" ");
}
