import type { ProcessDefinition } from "@ofrecord/schemas";
import { expect } from "vitest";
import type { CaseState } from "../state.ts";
import { policies } from "./state.ts";

/**
 * The rules of docs/glossary.md, "How the product writes", that a test can check, over every
 * sentence the engine renders: its common nouns lowercase except where a sentence opens or in a
 * numbered "Case 4"; names as authored and never quoted; a full stop at the end; no em-dash. Every name the sentences carry is distinctive and capitalized, and contains a common
 * noun, so a name that kept its capitals is told apart from running text that should not have.
 */
const nouns = [
  "Cases?",
  // The model's word for a step, in any case, is an internal word below.
  "Steps?",
  "Stages?",
  "Milestones?",
  "Records?",
  "Objects?",
  "Attributes?",
  "Evidence",
  "Decisions?",
  "Outcomes?",
  "Assignments?",
  "Process(?:es)?",
  "Projects?",
  "Roles?",
  "Polic(?:y|ies)",
  "Forms?",
  "Documents?",
  "Versions?",
  "Views?",
  "Members?",
  "Organizations?",
  "Audit packages?",
];
const capitalNoun = new RegExp(`\\b(?:${[...nouns, "Someone"].join("|")})\\b`, "g");

/**
 * The model's words a person never reads (docs/glossary.md, Internal words; interaction standard
 * CP-1), as `tools/biome/internal-words.grit` refuses them in the source's literals: held here too
 * for the sentences the engine composes around names.
 */
const internalWord =
  /\b(?:requirements?|rationale|attach(?:es|ed|ing)?|bind evidence|binding evidence|evidence binding|log in|magic link|past due|pools?|unsent (?:words|text)|case evaluation|its evaluation|claim (?:assignment|it|this)|decision table)\b/i;

/** What a sentence breaks, once the names in it are set aside. */
export function breaches(sentence: string, names: readonly string[]): string[] {
  const out: string[] = [];
  const text = [...names]
    .sort((a, b) => b.length - a.length)
    .reduce((s, name) => s.split(name).join("Nym"), sentence);
  for (const m of text.matchAll(capitalNoun)) {
    const before = text.slice(0, m.index);
    const opens = before.trim() === "" || /[.!?]\s+$/.test(before);
    const numbered = m[0] === "Case" && /^ \d/.test(text.slice((m.index ?? 0) + 4));
    if (!opens && !numbered) out.push(`capitalized "${m[0]}"`);
  }
  // A quote opens after anything but a letter or digit. A plural possessive, "the records' values",
  // is an apostrophe after an s and before a word, so it closes nothing.
  if (/["“”‘]|(^|[^\p{L}\p{N}])'|(?<!s(?=' [a-z]))'($|[\s.,;:)])/u.test(text))
    out.push("quotation mark");
  if (!sentence.trim().endsWith(".")) out.push("no full stop");
  if (sentence.includes("—")) out.push("em-dash");
  const internal = text.match(internalWord);
  if (internal) out.push(`internal word "${internal[0]}"`);
  if (/(^|[.!?]\s+)[a-z]/.test(text)) out.push("lowercase opening");
  if (/\b(?!sign-in\b|for-profit\b)[a-z]+(?:-[a-z0-9]+)+\b/.test(text)) out.push("raw id");
  return out;
}

export function expectWritten(sentences: string[], names: readonly string[]): void {
  const broken = sentences
    .map((s) => ({ s, why: breaches(s, names) }))
    .filter((b) => b.why.length > 0);
  expect(broken).toEqual([]);
}

/** Every name a definition carries: Requirements, their Outcomes and Roles, Stages, Milestones. */
export function definitionNames(d: ProcessDefinition): string[] {
  return [
    ...d.requirements.flatMap((r) => [
      r.name,
      ...(r.outcomes ?? []).map((o) => o.name),
      ...("role" in r.assignment ? [r.assignment.role] : []),
    ]),
    ...(d.stages ?? []).map((s) => s.name),
    ...d.milestones.map((m) => m.name),
    "Approve",
    "Return",
    "Submit",
    "Acknowledge",
  ];
}

export function stateNames(s: CaseState): string[] {
  return [
    ...definitionNames(s.definition),
    ...Object.values(s.names).flatMap((m: Record<string, string> | undefined) =>
      Object.values(m ?? {}),
    ),
    ...s.policies.map((p) => p.name),
  ];
}

/** Sample names, each a name that contains a common noun. */
export const name = {
  requirement: "Vendor Record Review",
  other: "Budget Case Check",
  milestone: "Final Decision",
  outcome: "Accept Version",
  role: "Project Approver",
  policy: "Records Policy",
  actor: "Ada Organization",
  attribute: "Form Amount",
  project: "Case Purchasing",
  check: "Quote Document Check",
  form: "Intake Form",
  field: "Vendor Record Name",
};
export const sampleNames = Object.values(name);

/** The fixture with every authored name made distinctive: "Zed Decision" for the Stage "Decision". */
export function renamed(s: CaseState): CaseState {
  const zed = (n: string) => `Zed ${n}`;
  const map = (m: Record<string, string> = {}) =>
    Object.fromEntries(Object.entries(m).map(([k, v]) => [k, zed(v)]));
  return {
    ...s,
    definition: {
      ...s.definition,
      requirements: s.definition.requirements.map((r) => ({ ...r, name: zed(r.name) })),
      stages: (s.definition.stages ?? []).map((x) => ({ ...x, name: zed(x.name) })),
      milestones: s.definition.milestones.map((x) => ({ ...x, name: zed(x.name) })),
    },
    names: {
      actors: map(s.names.actors),
      attributes: map(s.names.attributes),
      documentTypes: s.names.documentTypes,
      documents: map(s.names.documents),
      forms: map(s.names.forms),
    },
    policies: policies.map((p) => ({ ...p, name: zed(p.name) })),
  };
}
