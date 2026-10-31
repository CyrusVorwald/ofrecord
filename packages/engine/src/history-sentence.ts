import type {
  CaseCalendar,
  FinalState,
  HistoryChange,
  HistoryCommand,
  HistoryEntryPublic,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { checkDecidedSentence } from "./check-sentences.ts";
import { parseDay } from "./dates.ts";
import { actorName, nameOrId } from "./evaluate/names.ts";
import { milestoneDelta } from "./milestones.ts";
import { isWorkable } from "./status.ts";
import {
  capitalize,
  formatDate,
  formatDateTime,
  formResponse,
  humanizeKey,
  joinNames,
  stop,
  theMilestones,
} from "./text.ts";

/**
 * The sentence of a history entry (docs/audit-package.md, PDF section 3; `get-case-history`): who
 * did what, on whose behalf, and through which channel when it was not the web, then what the
 * command changed besides. The caller resolves every name from the version in force at the entry,
 * so this module looks nothing up.
 */
export type HistorySentenceEntry = Pick<
  HistoryEntryPublic,
  | "command"
  | "process_version_id"
  | "requirement_id"
  | "decision_id"
  | "attribute_value_id"
  | "actor_id"
  | "authority"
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
  /** The case calendar's zone, which a moved deadline's time is named in; UTC when absent. */
  timeZone?: string;
  /** The reader's time format, which a moved deadline's time is written in; 24-hour when absent. */
  timeFormat?: "24h" | "12h";
}

/**
 * How a history sentence, the Audit package, and a confirmation name a version or an Evidence item:
 * "Purchase request version 2", "Quote version 2", "Purchase request response".
 */
export const historyLabels = {
  version: (name: string, versionNumber: number | null): string =>
    `${name} version ${versionNumber}`,
  /** A Document's Version or a Form's response; null for an item the reader cannot see. */
  evidence(item: {
    document_name: string | null;
    version_number: number | null;
    form_name: string | null;
  }): string | null {
    if (item.document_name !== null)
      return historyLabels.version(item.document_name, item.version_number);
    return item.form_name === null ? null : formResponse(item.form_name);
  },
  /** The response a confirmation adds: "the Purchase request response". */
  theResponse: (form: string): string => `the ${formResponse(form)}`,
};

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
    definition.requirements.find((r) => r.id === id)?.name ??
    addedSpecs.get(id)?.name ??
    humanizeKey(id);
  const milestoneName = (id: string): string =>
    definition.milestones.find((m) => m.id === id)?.name ?? humanizeKey(id);
  return {
    requirement_name: entry.requirement_id === null ? null : requirementName(entry.requirement_id),
    open_requirements_after: Object.entries(entry.requirement_statuses_after)
      .filter(([, status]) => isWorkable(status))
      .map(([id]) => requirementName(id))
      .sort(byCodeUnit),
    milestone_names_after: entry.milestones_after.map(milestoneName),
  };
}

/**
 * How an Actor acted, said only when it was not the web or the System: "by email", "through the
 * API", "from the FAC" for what the single audit watch did (2), "in Teams" or "in Slack" for a
 * button on an approval card (ADR 0014), "through the assistant" for what the in-app assistant did
 * as the person who asked (ADR 0013), or through a named client. An App acting as itself
 * (`app:<slug>`) is the Actor its sentence names already, so nothing follows: "Expense sync
 * started the case." (wave 7, CMP-4); the entry keeps its channel.
 */
const channels: Record<string, string> = {
  web: "",
  system: "",
  check: "",
  email: " by email",
  api: " through the API",
  assistant: " through the assistant",
  fac: " from the FAC",
  teams: " in Teams",
  slack: " in Slack",
};

const through = (channel: string): string =>
  channel.startsWith("app:") ? "" : (channels[channel] ?? ` through ${channel}`);

const requirement = (names: HistoryNames, id: string | null): string =>
  id === null ? "a step" : nameOrId(names.requirements, id);

/** Whom the Actor acted for, after the act: " for Sam Lee", " for you"; empty for themselves. */
function forWhom(entry: HistorySentenceEntry, names: HistoryNames, reader?: string): string {
  const behalf = entry.on_behalf_of_actor_id;
  return behalf && behalf !== entry.actor_id
    ? ` for ${actorName(names.actors, behalf, reader)}`
    : "";
}

/**
 * The text of the Condition a decision set (2), then the reason the entry gives: "Ana Ruiz chose
 * Approve with conditions on Legal review: Provide the insurance certificate. Looks fine otherwise."
 */
const withReason = (entry: HistorySentenceEntry): string => {
  const [set] = entry.detail.changes.flatMap((c) =>
    c.kind === "added" && c.origin === "condition" ? [c.spec?.name] : [],
  );
  const said = [set, entry.reason?.trim()].filter(Boolean);
  return said.length ? `: ${said.map((x) => stop(x as string)).join(" ")}` : "";
};

const changedAttributes = (entry: HistorySentenceEntry, names: HistoryNames): string[] =>
  (entry.detail.changed_attributes ?? []).map((a) => nameOrId(names.attributes, a));

/** What the Actor did, after their name and before the channel. */
type Act = (entry: HistorySentenceEntry, names: HistoryNames, reader?: string) => string;

/** The act of each command; a re-evaluation is the System's and has a sentence of its own. */
const acts: Record<Exclude<HistoryCommand, "reevaluate">, Act> = {
  start_case: () => "started the case",
  decide: (entry, names) => {
    const req = requirement(names, entry.requirement_id);
    const outcome = entry.decision_id ? names.outcomes[entry.decision_id] : undefined;
    return outcome ? `chose ${outcome} on ${req}` : `decided ${req}`;
  },
  reconfirm: (entry, names) =>
    `reconfirmed the decision on ${requirement(names, entry.requirement_id)}`,
  add_evidence: (entry, names) => {
    const id = entry.evidence_ids[0];
    const label = (id && names.evidence[id]) || "evidence";
    const target =
      entry.requirement_id === null ? "the case" : requirement(names, entry.requirement_id);
    return `added ${label} to ${target}`;
  },
  set_fact: (entry, names) => {
    const value = entry.attribute_value_id ? names.values[entry.attribute_value_id] : undefined;
    if (value) {
      const name = nameOrId(names.attributes, value.attribute);
      return value.value === null ? `cleared ${name}` : `set ${name} to ${value.value}`;
    }
    // An entry that names its Attributes and no value cleared them.
    const changed = changedAttributes(entry, names);
    return changed.length ? `cleared ${joinNames(changed)}` : "changed the case details";
  },
  add_requirement: (entry, names) => `added ${requirement(names, entry.requirement_id)}`,
  remove_requirement: (entry, names) => `removed ${requirement(names, entry.requirement_id)}`,
  waive_requirement: (entry, names) => `waived ${requirement(names, entry.requirement_id)}`,
  override_veto: (entry, names) =>
    `overrode the veto on ${requirement(names, entry.requirement_id)}`,
  reopen_requirement: (entry, names) => `reopened ${requirement(names, entry.requirement_id)}`,
  close_case: () => "closed the case",
  reopen_case: () => "reopened the case",
  reassign: (entry, names, reader) => {
    const ids = entry.detail.reassignment?.actor_ids;
    // A claim rests on being in the pool: "Sam Lee assigned themselves Budget review.", or
    // "unassigned themselves from" it (2), or "stepped aside from Approval, so it asks Avery Admin".
    if (entry.authority === "eligibility") {
      const self = reader !== undefined && reader === entry.actor_id ? "yourself" : "themselves";
      const of = requirement(names, entry.requirement_id);
      // A step aside names the others it now asks (wave 7, outside O25).
      if (ids && !ids.includes(entry.actor_id))
        return `stepped aside from ${of}, so it asks ${joinNames(ids.map((id) => actorName(names.actors, id, reader)))}`;
      return ids ? `assigned ${self} ${of}` : `unassigned ${self} from ${of}`;
    }
    const to = ids
      ? joinNames(ids.map((id) => actorName(names.actors, id, reader)))
      : "everyone asked";
    return `reassigned ${requirement(names, entry.requirement_id)} to ${to}`;
  },
  remind: (entry, names, reader) =>
    `reminded ${remindedWhom(entry.detail.reminded, names.actors, reader)} about ${requirement(names, entry.requirement_id)}`,
  migrate_case: (entry, names) =>
    `moved the case to ${names.processVersions[entry.process_version_id] ?? "a new process version"}`,
};

function command(entry: HistorySentenceEntry, names: HistoryNames, reader?: string): string {
  // A Check's Decision says what it rested on, as its rationale does (A).
  const { checks } = entry.detail;
  const outcome = entry.decision_id ? names.outcomes[entry.decision_id] : undefined;
  if (entry.command === "decide" && checks?.length && outcome)
    return checkDecidedSentence({
      requirement: requirement(names, entry.requirement_id),
      outcome,
      checks,
    });
  if (entry.command === "reevaluate") {
    if (entry.detail.calendar)
      return "The open deadlines were counted again on the organization's working calendar";
    if (entry.detail.uninstalled)
      return `${entry.detail.uninstalled.app} was uninstalled, so what waited on it here was cancelled`;
    const changed = changedAttributes(entry, names);
    // The `opens` timer's re-evaluation changes no fact and records the opening (2).
    const opened = (entry.detail.opened ?? []).map((o) => requirement(names, o.requirement_id));
    if (!changed.length && opened.length) return `${capitalize(joinNames(opened))} opened`;
    return changed.length
      ? `The steps were rechecked after ${joinNames(changed)} changed`
      : "The steps were rechecked after a change to the record";
  }
  const act = acts[entry.command](entry, names, reader);
  const who = capitalize(actorName(names.actors, entry.actor_id, reader));
  return `${who} ${act}${forWhom(entry, names, reader)}${through(entry.channel)}${withReason(entry)}`;
}

const ended: Record<FinalState, string> = {
  approved: "The case ended as approved.",
  rejected: "The case ended as rejected.",
  closed: "The case ended as closed.",
};

/** The days of the week, Monday first, as a week is read; a day's number is its place plus one, mod 7. */
const week = "Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" ");

/** "Monday to Friday" for a run of three or more in the week's order, "every day", or a list. */
function workingDaysText(days: readonly number[]): string {
  const places = week.flatMap((_, i) => (days.includes((i + 1) % 7) ? [i] : []));
  if (places.length === 7 || places.length === 0) return "every day";
  const words = places.map((i) => week[i] as string);
  const run = places.every((x, i) => x === (places[0] as number) + i);
  return run && words.length > 2 ? `${words[0]} to ${words.at(-1)}` : joinNames(words);
}

const holidayNames: Record<CaseCalendar["holidays"], string[]> = {
  us_federal: ["US federal holidays"],
  us_federal_dc: ["US federal holidays", "Inauguration Day"],
  none: [],
};

/** "skipping US federal holidays and 2 closed days", or "with no holidays". */
function skippedText(c: CaseCalendar): string {
  const n = c.closedDays?.length ?? 0;
  const closed = n === 0 ? [] : [n === 1 ? "1 closed day" : `${n} closed days`];
  const skipped = [...holidayNames[c.holidays], ...closed];
  return skipped.length ? `skipping ${joinNames(skipped)}` : "with no holidays";
}

/**
 * Where and when a Case's deadlines count (docs/process-definition.md, Deadlines): "in
 * America/New_York, Monday to Friday, skipping US federal holidays"; with none, "in UTC, every day,
 * with no holidays".
 */
export function calendarWords(c: CaseCalendar | null): string {
  if (!c) return "in UTC, every day, with no holidays";
  return `in ${c.timeZone}, ${workingDaysText(c.workingDays)}, ${skippedText(c)}`;
}

/**
 * An Organization owner's act past separation of duties (docs/case-model.md, Authority): "Avery
 * Admin acted past separation of duties as an organization owner, since they submitted the case."
 */
function bypassClauses(entry: HistorySentenceEntry, names: HistoryNames, reader?: string) {
  const past = entry.detail.separation_bypassed;
  if (!past) return [];
  const you = reader !== undefined && reader === entry.actor_id;
  const who = capitalize(actorName(names.actors, entry.actor_id, reader));
  const since =
    past.requirement_id === null
      ? "submitted the case"
      : `decided ${requirement(names, past.requirement_id)}`;
  return [
    `${who} acted past separation of duties as an organization owner, since ${you ? "you" : "they"} ${since}.`,
  ];
}

/** "was" or "were", after a list of names. */
const were = (names: string[]): string => (names.length === 1 ? "was" : "were");

type DeadlineDetail = { due_at: string | null; due_on?: string | undefined };

/** A recorded deadline: a fact deadline's own day, else the instant it falls due, which may move within a day. */
const deadlineText = (
  d: DeadlineDetail,
  timeZone?: string,
  format?: HistoryNames["timeFormat"],
): string =>
  d.due_on
    ? formatDate(parseDay(d.due_on) as Date)
    : formatDateTime(new Date(d.due_at as string), timeZone, format);

/**
 * Each deadline the command moved (docs/process-definition.md, Deadlines): "Budget review is now
 * due on 30 September 2026, not 31 August 2026."; "Budget review no longer has a deadline." A deadline
 * set as its Requirement opened is not a move, nor is a day kept that another zone ends later.
 */
function deadlineClauses(entry: HistorySentenceEntry, names: HistoryNames): string[] {
  return (entry.detail.deadlines ?? []).flatMap((d) => {
    if (!d.was) return [];
    const req = capitalize(requirement(names, d.requirement_id));
    if (d.due_at === null) return [`${req} no longer has a deadline.`];
    const now = deadlineText(d, names.timeZone, names.timeFormat);
    // A day kept in another zone moved its instant, not the day a person reads.
    if (d.was.due_at !== null && deadlineText(d.was, names.timeZone, names.timeFormat) === now)
      return [];
    const not =
      d.was.due_at === null ? "" : `, not ${deadlineText(d.was, names.timeZone, names.timeFormat)}`;
    return [`${req} is now due on ${now}${not}.`];
  });
}

/**
 * What a command changed besides its own act: Requirements sent back by a Return, Requirements the
 * new version added, removed, or tightened, deadlines moved, and the end of the Case. A change that is the command
 * itself (the waiver of a waive, the end of a close) is already the sentence.
 */
function changeClauses(
  entry: HistorySentenceEntry,
  names: HistoryNames,
  reader?: string,
): string[] {
  const changes: HistoryChange[] = entry.detail.changes;
  const req = (id: string) => requirement(names, id);
  const clauses: string[] = bypassClauses(entry, names, reader);
  for (const c of changes) {
    if (c.kind === "returned")
      clauses.push(`${capitalize(req(c.requirementId))} was sent back for resubmission.`);
  }
  const added = changes.flatMap((c) =>
    c.kind === "added" && c.byMigration ? [req(c.requirementId)] : [],
  );
  if (added.length) clauses.push(`${joinNames(added)} ${were(added)} added by the new version.`);
  const removed = changes.flatMap((c) =>
    c.kind === "removed" && c.byMigration ? [req(c.requirementId)] : [],
  );
  if (removed.length)
    clauses.push(`${joinNames(removed)} ${were(removed)} removed by the new version.`);
  const migrated = changes.flatMap((c) => (c.kind === "migrated" ? c.requirementIds.map(req) : []));
  if (migrated.length) {
    clauses.push(
      `${joinNames(migrated)} ${migrated.length === 1 ? "asks" : "ask"} more under the new version.`,
    );
  }
  const { calendar } = entry.detail;
  if (calendar)
    clauses.push(
      `Deadlines now count ${calendarWords(calendar.to)}.`,
      `Before, they counted ${calendarWords(calendar.from)}.`,
    );
  clauses.push(...deadlineClauses(entry, names));
  const end = changes.find((c) => c.kind === "ended");
  if (end && entry.command !== "close_case") clauses.push(ended[end.state]);
  const changed = entry.command === "reopen_case" ? changedAttributes(entry, names) : [];
  if (changed.length) clauses.push(`${joinNames(changed)} changed while the case was ended.`);
  return clauses;
}

/**
 * The Actors an entry's detail names that its sentence names too: whom a reassignment asks and
 * whom a remind reminded. A reader resolves their names from these (quality K-7).
 */
export function sentenceActorIds(detail: HistoryEntryPublic["detail"]): string[] {
  return [...(detail.reassignment?.actor_ids ?? []), ...(detail.reminded?.actor_ids ?? [])];
}

/**
 * "Ana Ruiz chose Approve on Legal review by email. The case ended as approved.", calling the
 * reader, when given, "you". The instant is shown beside it, not in it.
 */
export function historySentence(
  entry: HistorySentenceEntry,
  names: HistoryNames,
  reader?: string,
): string {
  return [stop(command(entry, names, reader)), ...changeClauses(entry, names, reader)].join(" ");
}

/** "Open: Budget review and Legal review.", or "Nothing open.": what a Case still has to work. */
export const openSentence = (open: string[]): string =>
  open.length ? `Open: ${joinNames(open)}.` : "Nothing open.";

/**
 * "Active stage: Review. Open: Budget review.": where a Case not yet ended stands, its active
 * Stages, then its open Requirements in code-unit order; "No active stage. Nothing open." with none.
 */
export const standingSentence = (stages: string[], open: string[]): string =>
  `${stages.length ? `Active stage${stages.length === 1 ? "" : "s"}: ${joinNames(stages)}.` : "No active stage."} ${openSentence([...open].sort(byCodeUnit))}`;

/**
 * "Started automatically on 1 October 2026.": a Case the System started, by a schedule or a rule;
 * the day as `startSentence` gives it, in the case calendar's zone when given, else UTC.
 */
export const automaticStart = (at: Date, timeZone?: string): string =>
  `Started automatically on ${formatDate(at, timeZone)}.`;

/** "Started by Riley Requester on 1 October 2026.": who started a Case, and when, in `timeZone`. */
export const startSentence = (
  actors: Record<string, string>,
  by: string,
  at: Date,
  timeZone?: string,
): string => `Started by ${actorName(actors, by)} on ${formatDate(at, timeZone)}.`;

/**
 * Where the Case stood after the entry: "Open: Budget review and Legal review. Reached the
 * Submitted milestone. Lost the Approved milestone." The open Requirements and the Milestones
 * reached are the entry's own name fields; a lost Milestone is named from `names`.
 */
export function historyStateSentence(entry: HistorySentenceEntry, names: HistoryNames): string {
  const open = entry.open_requirements_after;
  const reached = entry.milestone_names_after;
  const lost = milestoneDelta(entry.milestones_before, entry.milestones_after).lost.map((id) =>
    nameOrId(names.milestones, id),
  );
  const milestones = (verb: string, list: string[]) =>
    list.length ? [`${verb} ${theMilestones(list)}.`] : [];
  return [openSentence(open), ...milestones("Reached", reached), ...milestones("Lost", lost)].join(
    " ",
  );
}

/**
 * Whom a `remind` reminded, as its entry and its preview say it: the people its open Assignments
 * named, then each pool by its Role, never the pool's members (wave 7, CL-3): "Sam Lee and the
 * Approver role", "the Approver and Finance roles".
 */
export function remindedWhom(
  reminded: { actor_ids: readonly string[]; roles?: readonly string[] | undefined } | undefined,
  actors: Record<string, string>,
  reader?: string,
): string {
  // In reading order, by name, whatever order their ids sort in.
  const people = [...(reminded?.actor_ids ?? [])]
    .sort((a, b) => byCodeUnit(actorName(actors, a), actorName(actors, b)))
    .map((id) => actorName(actors, id, reader));
  const roles = reminded?.roles ?? [];
  const pools = roles.length
    ? [`the ${joinNames([...roles])} ${roles.length === 1 ? "role" : "roles"}`]
    : [];
  const whom = [...people, ...pools];
  return whom.length ? joinNames(whom) : "the people asked";
}
