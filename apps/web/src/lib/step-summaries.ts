import type { Requirement } from "@ofrecord/schemas";
import { counted } from "./format";

// What each folded row of an open step says while closed (wave 7, authoring A15), as the step's
// Outcomes already says "Approve, Return (the default)": its value where it holds one that is not
// the default, so nothing that matters is hidden by folding it. Fixed sentences about the reader's
// own controls; every sentence about a case stays the engine's.

const and = new Intl.ListFormat("en", { type: "conjunction" });
const list = (names: string[]) => and.format(names);

/**
 * Names by id: the process's steps and milestones (`milestones` naming those that are), its
 * stages, its policies, document types and forms.
 */
export interface StepNames {
  parts: Record<string, string>;
  milestones: Record<string, string>;
  stages: Record<string, string>;
  policies: Record<string, string>;
  types: Record<string, string>;
  forms: Record<string, string>;
}

const named = (map: Record<string, string>, ids: readonly string[]) =>
  ids.map((id) => map[id] || id);

/**
 * When it applies: "Always", or its condition as the engine writes it in `explained`, the check's
 * "Legal review applies when Amount is at least 25,000, under Procurement policy." (review S6);
 * until the check has answered, that a condition decides.
 */
export function whenSummary(r: Requirement, explained?: string) {
  if (!r.appliesWhen) return "Always";
  const lead = `${r.name} applies `;
  const clause = explained?.startsWith(lead)
    ? explained.slice(lead.length).replace(/(, under .*)?\.$/, "")
    : undefined;
  return clause ? clause.replace(/^when/, "When") : "Only when its condition holds";
}

/** Its stage and what it waits for: "Review · after Quote", or "No stage · at the start". */
export const orderSummary = (r: Requirement, stage: string | undefined, names: StepNames) => {
  // A milestone said as the engine says one, "the Reviewed milestone" (review S6).
  const waits = (r.dependsOn ?? []).map((id) =>
    id in names.milestones ? `the ${names.milestones[id]} milestone` : names.parts[id] || id,
  );
  return `${stage ?? "No stage"} · ${waits.length ? `after ${list(waits)}` : "at the start"}`;
};

/** How many decide it, and who may not: "1 decision · not by the submitter · mandatory". */
export function decidersSummary(r: Requirement, names: StepNames) {
  const by = r.satisfiedBy;
  const decisions =
    "all" in by ? "everyone asked" : "atLeast" in by ? `${by.atLeast} decisions` : "1 decision";
  return [
    decisions,
    r.distinctFromSubmitter && "not by the submitter",
    r.distinctFrom?.length && `not by whoever decided ${list(named(names.parts, r.distinctFrom))}`,
    r.enforcement !== "standard" && r.enforcement,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The documents and forms it asks for, or "None". */
export function documentsSummary(r: Requirement, names: StepNames) {
  const asked = [
    ...named(names.types, [...new Set((r.requires?.documents ?? []).map((d) => d.type))]),
    ...named(names.forms, r.requires?.forms ?? []),
  ];
  return asked.length ? list(asked) : "None";
}

/** The policies it is decided under, or "None". */
export const policySummary = (r: Requirement, names: StepNames) =>
  r.cites?.length ? list(named(names.policies, r.cites)) : "None";

/** When it opens, whom it escalates to, and whom it asks when no one else may: or "None". */
export function escalationSummary(r: Requirement) {
  const parts = [
    r.opensFrom && "opens after a date",
    r.escalation && "escalates when overdue",
    r.fallback && "a fallback is named",
  ].filter(Boolean) as string[];
  return parts.length ? parts.join(" · ").replace(/^./, (c) => c.toUpperCase()) : "None";
}

/** Whether it is on every case or added only when needed, and by whom. */
export const whenNeededSummary = (r: Requirement) =>
  r.discretionary
    ? `Added only when needed${r.plannableBy?.length ? `, also by ${list(r.plannableBy)}` : ""}`
    : "On every case it applies to";

/** How many Checks it has: "None", "1 check", "2 checks". */
export const checksSummary = (r: Requirement) => {
  const n = r.checks?.length ?? 0;
  return n ? counted(n, "check") : "None";
};

/** Its description's start, or "None". */
export const descriptionSummary = (r: Requirement) => {
  const text = r.description?.trim();
  if (!text) return "None";
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
};
