import type {
  Check,
  CheckAnswer,
  CheckInput,
  ChecksCeiling,
  Finding,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { checksCeilings, dateAttributeTypes, isJudgement } from "@ofrecord/schemas/lists";
import { checkInputs, checksOf } from "./checks.ts";
import type { Normalized, NormalizedRequirement } from "./definition.ts";
import { CHECKS_UNAVAILABLE, findings } from "./findings.ts";
import type { CheckEnvironment, References } from "./state.ts";
import { bySlug, documentAsk, joinNames, renderLiteral, typeName } from "./text.ts";
import { attributeOf } from "./verify-rules.ts";

/**
 * A Check, the name of what it is attached to, and that one thing: a Form or a document type by
 * slug, or a Requirement.
 */
interface Attached {
  check: Check;
  item: string;
  form?: string;
  documentType?: string;
  requirement?: NormalizedRequirement;
}

/** One input of a Check: its label, whether the place it reads from has it, and its type. */
interface Source {
  label: string;
  known: boolean;
  owner: string;
  type?: string | undefined;
}

const answerPhrases: Record<CheckAnswer["type"], string> = {
  yes_no: "a yes or no answer",
  choice: "one of named choices",
  score: "a score",
  value: "a value",
};
/** The field and Attribute types a `value` answer of each kind is compared with. */
const comparable = {
  number: ["number", "rating"],
  amount: ["currency", "number"],
  date: dateAttributeTypes,
  text: ["text", "long_text"],
} as const;
const typePhrases: Record<string, string> & Record<keyof typeof comparable, string> = {
  number: "a number",
  rating: "a number",
  amount: "an amount",
  currency: "an amount",
  date: "a date",
  timestamp: "a date",
  checkbox: "yes or no",
  multi_select: "a list",
  list: "a list",
  text: "text",
  long_text: "text",
};

/** Whether `a` allows more than `b`, in the schemas' order: off, advise, require, decide. */
const above = (a: ChecksCeiling, b: ChecksCeiling): boolean =>
  checksCeilings.indexOf(a) > checksCeilings.indexOf(b);

function attached(n: Normalized, references: References): Attached[] {
  const types = bySlug(references.documentTypes);
  return checksOf(n.definition).map(({ check, on }) => {
    if (on.kind === "requirement") {
      const r = n.requirements.get(on.id) as NormalizedRequirement;
      return { check, item: r.name, requirement: r };
    }
    if (on.kind === "documentType")
      return { check, item: `the ${typeName(types, on.slug)}`, documentType: on.slug };
    const form = references.formFields?.find((f) => f.slug === on.slug);
    return { check, item: form?.name ?? on.slug, form: on.slug };
  });
}

/** A document of the Check's document type, or one its Requirement asks for, by type and role. */
const documentKnown = (input: { document: string; role?: string | undefined }, a: Attached) =>
  a.documentType !== undefined
    ? input.document === a.documentType
    : (a.requirement?.requires?.documents ?? []).some(
        (e) => e.type === input.document && (input.role === undefined || e.role === input.role),
      );

/**
 * A field of the Form a Check is attached to, else of the intake Form; a fact of the Case, which a
 * Form's Check may not read; a document the Requirement asks for, or of the Check's document type.
 * A field of a Form `formFields` does not list is taken as known.
 */
function sourceOf(input: CheckInput, a: Attached, n: Normalized, references: References): Source {
  if ("field" in input) {
    const slug = a.form ?? n.definition.intake;
    const form = references.formFields?.find((f) => f.slug === slug);
    const field = form?.fields.find((f) => f.slug === input.field);
    return {
      label: field?.label ?? input.field,
      known: !form || field !== undefined,
      owner: form?.name ?? slug,
      type: field?.type,
    };
  }
  if ("fact" in input) {
    const attribute = attributeOf(references, input.fact);
    const onForm = a.form !== undefined;
    return {
      label: attribute?.name ?? input.fact,
      known: !onForm && attribute !== undefined,
      owner: onForm ? a.item : "this project",
      type: attribute?.multiValue ? "list" : attribute?.type,
    };
  }
  if ("document" in input) {
    const ask = documentAsk({ ...input, type: input.document }, bySlug(references.documentTypes));
    const label = input.role ? ask.label : `the ${ask.label}`;
    return { label, known: documentKnown(input, a), owner: a.item };
  }
  return { label: "the reviewer's reason", known: true, owner: a.item };
}

/** A `decide` Check where it cannot decide, without a threshold, or weakening a separation rule. */
function placementFindings(a: Attached, n: Normalized): Finding[] {
  if (a.check.setting !== "decide") return [];
  const out = a.check.threshold === undefined ? [findings.checkThresholdMissing(a)] : [];
  const r = a.requirement;
  if (!r) return [...out, findings.checkDecideMisplaced(a, a.item)];
  if (isJudgement(r.kind)) out.push(findings.checkDecidesJudgement(a, r.name, r.kind));
  if ("all" in r.satisfiedBy) out.push(findings.checkCannotSatisfy(a, r.name));
  for (const o of n.requirements.values()) {
    if (o.id !== r.id && (o.distinctFrom?.includes(r.id) || r.distinctFrom?.includes(o.id)))
      out.push(findings.checkWeakensSeparation({ check: a.check, requirement: r }, o));
  }
  return out;
}

/**
 * Each input the place it reads from lacks, and a value compared with a field or fact of another
 * type. `sources` are the reads', then the compared one's.
 */
function inputFindings(a: Attached, sources: Source[]): Finding[] {
  const unknown = sources
    .filter((s) => !s.known)
    .map((s) => findings.checkUnknownInput(a, s.label, s.owner));
  const answer = a.check.answer;
  const s = sources[a.check.reads.length];
  if (answer.type !== "value" || !s) return unknown;
  const types: readonly string[] = comparable[answer.of];
  if (!s.known || s.type === undefined || types.includes(s.type)) return unknown;
  const other = typePhrases[s.type] ?? "text";
  return [...unknown, findings.checkCompareType(a, typePhrases[answer.of], s.label, other)];
}

/** Fewer than two choices, an expected choice not offered, or a score expected out of range. */
function answerFindings(a: Attached): Finding[] {
  const answer = a.check.answer;
  if (answer.type === "choice") {
    const ids = answer.choices.map((c) => c.id);
    if (ids.length < 2) return [findings.checkTooFewChoices(a)];
    const named = answer.expect.filter((id) => !ids.includes(id));
    return named.length > 0 ? [findings.checkExpectsUnknown(a, joinNames(named))] : [];
  }
  if (answer.type !== "score") return [];
  const { min, max, expectAtLeast } = answer;
  return expectAtLeast < min || expectAtLeast > max
    ? [findings.checkExpectsUnknown(a, renderLiteral(expectAtLeast))]
    : [];
}

/** A threshold or sample outside 0 to 1, one finding each. */
const rangeFindings = (a: Attached): Finding[] =>
  (["threshold", "sample"] as const).flatMap((field) => {
    const value = a.check[field];
    return value !== undefined && (value < 0 || value > 1)
      ? [findings.checkThresholdRange(a, field, renderLiteral(value))]
      : [];
  });

/** The reviewer's reason read where no Return reopens what the Check is attached to. */
function returnReasonFindings(a: Attached, n: Normalized): Finding[] {
  if (!a.check.reads.some((input) => "returnReason" in input)) return [];
  const id = a.requirement?.id;
  const returned = [...n.requirements.values()].some((o) =>
    o.outcomes.some((x) => id !== undefined && x.returns.includes(id)),
  );
  return returned ? [] : [findings.checkReturnReason(a, a.item)];
}

/** A Form other than the intake Form, or a document type no Requirement asks for. */
function neverRuns(a: Attached, n: Normalized): boolean {
  if (a.form !== undefined) return a.form !== n.definition.intake;
  const type = a.documentType;
  if (type === undefined) return false;
  return ![...n.requirements.values()].some((r) =>
    r.requires?.documents?.some((e) => e.type === type),
  );
}

/**
 * What this deployment will not run: every Check when Checks are unavailable, else above the
 * ceiling in force, which is advise when the model reports no confidence (docs/assisted-submission.md,
 * The dial and the ceiling), or an answer the model lacks.
 */
function deploymentFindings(a: Attached, environment: CheckEnvironment): Finding[] {
  const model = modelInUse(environment.ceiling, environment.model);
  if (!model) return [findings.checksUnavailable(a)];
  const ceiling =
    !model.reportsConfidence && above(environment.ceiling, "advise")
      ? "advise"
      : environment.ceiling;
  const type = a.check.answer.type;
  return [
    ...(above(a.check.setting, ceiling) ? [findings.checkCapped(a, a.check.setting, ceiling)] : []),
    ...(model.answerTypes.includes(type)
      ? []
      : [findings.checkUnsupportedAnswer(a, answerPhrases[type])]),
  ];
}

/** A setting that rises to `decide` from the current version's, which `check-unproven` reads. */
export const risesToDecide = (setting: ChecksCeiling, current: ChecksCeiling | undefined) =>
  setting === "decide" && current !== "decide";

/** A setting above the current version's, which `check-setting-raised` reads. */
export const raisedFrom = (
  setting: ChecksCeiling,
  current: ChecksCeiling | undefined,
): current is ChecksCeiling => current !== undefined && above(setting, current);

/** How many scored runs a Check needs before it decides alone (docs/assisted-submission.md, Proving). */
export const PROVEN_AT = 60;

/** A setting raised from the current version's, with the figures; a rise to decide on too few. */
function raiseFindings(a: Attached, environment: CheckEnvironment): Finding[] {
  const { id, setting } = a.check;
  const current = environment.current[id];
  const { hits, scored } = environment.figures[id] ?? { hits: 0, scored: 0 };
  return [
    ...(risesToDecide(setting, current) && scored < PROVEN_AT
      ? [findings.checkUnproven(a, scored, PROVEN_AT)]
      : []),
    ...(raisedFrom(setting, current)
      ? [findings.checkSettingRaised(a, current, setting, hits, scored)]
      : []),
  ];
}

/** `unknown-reference` for a Form or document type a Checks entry names that does not exist. */
const entryFindings = (d: ProcessDefinition, references: References): Finding[] =>
  [
    ...(d.forms ?? []).map((f) => [f.form, references.forms.includes(f.form)] as const),
    ...(d.documentTypes ?? []).map(
      (t) => [t.type, references.documentTypes.some((x) => x.slug === t.type)] as const,
    ),
  ].flatMap(([slug, exists]) => (exists ? [] : [findings.unknownReference(d.name, slug)]));

/** No adapter and a ceiling of off: the environment when the service passes none. */
const unavailable: CheckEnvironment = { ceiling: "off", model: null, current: {}, figures: {} };

/** The model Checks run on: none with no adapter or a ceiling of off, when no Check runs. */
export const modelInUse = <M>(ceiling: ChecksCeiling, model: M | null | undefined): M | null =>
  ceiling === "off" ? null : (model ?? null);

/**
 * The line the Process author reads once while no Check runs, with no adapter or a ceiling of off
 * (docs/assisted-submission.md, The Process author); null while Checks run.
 */
export const unavailableSentence = (environment = unavailable): string | null =>
  modelInUse(environment.ceiling, environment.model) ? null : CHECKS_UNAVAILABLE;

/** The findings about a definition's Checks (docs/assisted-submission.md, Verification). */
export function checkFindings(n: Normalized, references: References): Finding[] {
  const environment = references.checks ?? unavailable;
  return [
    ...entryFindings(n.definition, references),
    ...attached(n, references).flatMap((a) => {
      const sources = checkInputs(a.check).map((input) => sourceOf(input, a, n, references));
      const read = sources.slice(0, a.check.reads.length).map((s) => s.label);
      return [
        ...placementFindings(a, n),
        ...inputFindings(a, sources),
        ...answerFindings(a),
        ...rangeFindings(a),
        ...returnReasonFindings(a, n),
        ...(neverRuns(a, n) ? [findings.checkNeverRuns(a, a.item)] : []),
        ...deploymentFindings(a, environment),
        ...raiseFindings(a, environment),
        read.length === 0 ? findings.checkNoInput(a) : findings.checkReads(a, joinNames(read)),
      ];
    }),
  ];
}
