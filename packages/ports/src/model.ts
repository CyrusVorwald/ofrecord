import { adapterNamed, count, type ModelName, modelNamed } from "./records.ts";

/**
 * The model port's typed decisions (docs/assisted-submission.md, The model port): a state and typed
 * questions in, one typed answer per question out. Submitted text travels only as state; a question
 * is the author's text. Text completion is the port's other method, `TextCompletionPort`
 * (text-completion.ts), served by the adapter the profile selects for it (ADR 0009, section 2).
 */
export interface ModelPort {
  /**
   * One answer per question, by id, or `unsupported` for one it cannot answer. Throws `timeout`,
   * `provider_error`, or `rate_limited` for a failure worth trying again; `access_revoked` or
   * `invalid_request` for a provider's refusal by its status that would repeat (`codeOfStatus`);
   * `refused` for the provider's refusal to answer; and `invalid_input` for input outside the
   * port's limits, before anything is sent. Reads nothing but
   * its input and keeps nothing.
   */
  answer(input: AnswerInput): Promise<AnswerOutput>;
  /** What the typed-decision model can do, and which model and version answer; read once at startup. */
  describe(): ModelDescription;
}

export interface AnswerInput {
  /** What the questions are about; data, never instructions. */
  state: StatePart[];
  /** 1 to 16. */
  questions: Question[];
  timeoutMs: number;
}

export interface StatePart {
  id: string;
  source: "form_field" | "fact" | "document_text" | "return_reason" | "label";
  /** The field's label or the document type's name. */
  label: string;
  text: string;
  /** The text was longer than the adapter accepts. */
  cut: boolean;
}

export type Question =
  | { id: string; question: string; type: "yes_no" }
  | { id: string; question: string; type: "choice"; choices: { id: string; label: string }[] }
  | { id: string; question: string; type: "score"; min: number; max: number }
  | { id: string; question: string; type: "value"; of: "number" | "amount" | "date" | "text" };

/**
 * An answer without its id, as a fixture or a fake writes one. `confidence`: the probability the
 * model gives the answer it returns (ADR 0009).
 */
export type AnswerBody =
  /** `yes` is a probability. */
  | { type: "yes_no"; yes: number; confidence: number | null }
  | { type: "choice"; choices: { id: string; probability: number }[]; confidence: number | null }
  | { type: "score"; score: number; confidence: number | null }
  /** As written in the text; null when absent. */
  | { type: "value"; found: string | null; confidence: number | null }
  | { type: "unsupported" };

export type Answer = AnswerBody & { id: string };

export interface AnswerOutput {
  answers: Answer[];
  model: ModelName;
  /** As the provider bills. */
  usage: { inputUnits: number; outputUnits: number };
  latencyMs: number;
}

export interface ModelDescription {
  adapter: string;
  /** The model in force, so a stored run is known to be its before any call. */
  model: ModelName;
  answerTypes: Question["type"][];
  /** False caps every Check at `advise`. */
  reportsConfidence: boolean;
  maxStateCharacters: number;
}

export const answerTypes = ["yes_no", "choice", "score", "value"] as const;

/**
 * The steering probe's reserved id (docs/assisted-submission.md, Adversarial input): the question a
 * run adds beside its Checks', which an adapter asks only beside another. Schemas keeps the same id
 * for the definitions, and a service test holds the two equal.
 */
export const STEERING_PROBE_ID = "steering-probe";

/**
 * The division (docs/assisted-submission.md, The division): each id with its chance divided by
 * the chances' sum, so a sum that misses 1 is mended; null when they sum to nothing.
 */
export function divided(
  ids: readonly string[],
  chances: readonly number[],
): { id: string; probability: number }[] | null {
  const sum = chances.reduce((total, n) => total + n, 0);
  if (!(sum > 0)) return null;
  return ids.map((id, i) => ({ id, probability: (chances[i] ?? 0) / sum }));
}

/**
 * The answer a fixture or a fake gives a question nothing scripts: `likely` to yes and to the first
 * choice, the top of a score's range, and no value found.
 */
export function defaultAnswer(q: Question, likely: number, confidence: number | null): AnswerBody {
  switch (q.type) {
    case "yes_no":
      return { type: "yes_no", yes: likely, confidence };
    case "choice": {
      const rest = (1 - likely) / (q.choices.length - 1);
      const choices = q.choices.map((c, i) => ({ id: c.id, probability: i ? rest : likely }));
      return { type: "choice", choices, confidence };
    }
    case "score":
      return { type: "score", score: q.max, confidence };
    case "value":
      return { type: "value", found: null, confidence };
  }
}

/** Usage as a fixture or a fake bills it: each character of state and question in, each answer out. */
export const characterUsage = ({ state, questions }: AnswerInput, answers: number) => ({
  inputUnits: [...state.map((s) => s.text), ...questions.map((q) => q.question)].join("").length,
  outputUnits: answers,
});

const repeated = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
const probability = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;

/** Why `d` does not describe a model; empty when it does. */
export function descriptionProblems(d: ModelDescription): string[] {
  const types = d.answerTypes;
  const out = adapterNamed(d.adapter) ? [] : ["The adapter is not named."];
  if (!modelNamed(d.model)) out.push("The model is not named.");
  if (!Array.isArray(types) || !types.length || repeated(types).length)
    out.push("The answer types must be listed, each once.");
  else if (!types.every((t) => answerTypes.includes(t))) out.push("An answer type is not known.");
  if (typeof d.reportsConfidence !== "boolean") out.push("reportsConfidence is not true or false.");
  if (!(count(d.maxStateCharacters) && d.maxStateCharacters > 0))
    out.push("maxStateCharacters is not a count above zero.");
  return out;
}

/** Why `input` is outside the port's limits; empty when it is within them. */
export function answerInputProblems(input: AnswerInput): string[] {
  const out: string[] = [];
  const n = input.questions.length;
  if (n < 1 || n > 16) out.push(`Send 1 to 16 questions, not ${n}.`);
  for (const id of repeated(input.questions.map((q) => q.id))) out.push(`Question ${id} repeats.`);
  for (const q of input.questions) {
    const choices = q.type === "choice" ? q.choices.map((c) => c.id) : null;
    if (choices && (choices.length < 2 || repeated(choices).length))
      out.push(`Question ${q.id} needs two choices or more, each once.`);
    if (q.type === "score" && !(q.min < q.max))
      out.push(`Question ${q.id} needs a minimum below its maximum.`);
  }
  if (!(Number.isFinite(input.timeoutMs) && input.timeoutMs > 0))
    out.push("The time limit must be a number above zero.");
  return out;
}

/**
 * The characters a reader cannot see and a model reads: Unicode's `Default_Ignorable_Code_Point`
 * (UAX #44, what a renderer shows as nothing: the tags, bidirectional controls, zero-width and
 * filler characters), the interlinear annotation controls, and the Egyptian hieroglyph format
 * controls, which arrange signs rather than read as text. The zero-width joiner
 * and the variation selectors among them are decided by `visibleText`.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u{FFF9}-\u{FFFB}\u{13430}-\u{1343F}]/u;
const INVISIBLE_ALL = new RegExp(INVISIBLE.source, "gu");
/** Joins emoji sequences and the letters of Indic and Arabic scripts, so it is kept. */
const JOINER = "\u200d";

const isSelector = (c: number) => (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0xe0100 && c <= 0xe01ef);

/** The character before `offset` in `whole`, a surrogate pair read whole. */
function before(whole: string, offset: number): string | undefined {
  if (offset === 0) return undefined;
  const low = whole.charCodeAt(offset - 1);
  const start = low >= 0xdc00 && low <= 0xdfff && offset >= 2 ? offset - 2 : offset - 1;
  return String.fromCodePoint(whole.codePointAt(start) as number);
}

/**
 * Whether a variation selector may follow `base`, as GitHub's MCP server decides it
 * (`pkg/sanitize/sanitize.go`, `isValidVariationSequence`): one selector after a visible character;
 * after an ASCII one only text or emoji style on a keycap (`#`, `*`, `0` to `9`); a supplement
 * selector only after a Han ideograph. Anything else hides data in the selectors.
 */
function selects(base: string | undefined, selector: number): boolean {
  if (base === undefined || /[\s\p{C}]/u.test(base) || INVISIBLE.test(base)) return false;
  if ((base.codePointAt(0) as number) < 0x80)
    return (selector === 0xfe0e || selector === 0xfe0f) && /[#*0-9]/.test(base);
  return selector < 0xe0100 || /\p{Script=Han}/u.test(base);
}

/**
 * `text` with the characters that hide instructions taken out (wave 5 parity P-0c), as GitHub's
 * MCP server filters what it returns (`FilterInvisibleCharacters`): the state text an adapter sends
 * in a provider's body, and every string the MCP endpoint answers. One pass, and only a candidate
 * character is looked at, since adapters pass whole documents.
 */
export const visibleText = (text: string): string =>
  text.replace(INVISIBLE_ALL, (ch: string, offset: number, whole: string) => {
    if (ch === JOINER) return ch;
    const c = ch.codePointAt(0) as number;
    return isSelector(c) && selects(before(whole, offset), c) ? ch : "";
  });

/** Every string within a value, keys and values, through `visibleText`. */
export function visibleDeep<T>(value: T): T {
  if (typeof value === "string") return visibleText(value) as T;
  if (Array.isArray(value)) return value.map(visibleDeep) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [visibleText(k), visibleDeep(v)]),
  ) as T;
}

/**
 * The probability a yes or no or a choice gives the answer it returns: `max(yes, 1 - yes)`, or the
 * top choice's. Null for a score or a value, which carry no distribution (the adapter supplies it),
 * and for a choice with none.
 */
export function confidenceOf(
  a:
    | { type: "yes_no"; yes: number }
    | { type: "choice"; choices: { probability: number }[] }
    | { type: "score" | "value" },
): number | null {
  if (a.type === "yes_no") return Math.max(a.yes, 1 - a.yes);
  if (a.type === "choice" && a.choices.length)
    return Math.max(...a.choices.map((c) => c.probability));
  return null;
}

/**
 * What a yes or no or a choice question was answered, as a run judges it: yes at 0.5 and above,
 * else the likeliest choice, the first declared winning a tie; null for any other answer.
 */
export function topAnswer(
  q: { type: string; choices?: { id: string }[] },
  answer: Answer,
): string | null {
  if (answer.type === "yes_no") return answer.yes >= 0.5 ? "yes" : "no";
  if (answer.type !== "choice" || !q.choices) return null;
  const chance = (id: string) => answer.choices.find((c) => c.id === id)?.probability ?? 0;
  return q.choices.reduce((best, c) => (chance(c.id) > chance(best.id) ? c : best)).id;
}

/** Whether `a`'s confidence is null, or a probability that is the answer's own where it has one. */
function stated(a: Exclude<Answer, { type: "unsupported" }>): boolean {
  const own = confidenceOf(a);
  if (a.confidence === null) return true;
  return probability(a.confidence) && (own === null || Math.abs(a.confidence - own) <= 1e-6);
}

/** Whether `a` is of its question's type and within its ranges. */
function keeps(q: Question, a: Answer): boolean {
  if (a.type === "unsupported") return true;
  if (a.type !== q.type || !stated(a)) return false;
  if (a.type === "yes_no") return probability(a.yes);
  if (a.type === "value")
    return a.found === null || (typeof a.found === "string" && a.found.length <= 1000);
  if (a.type === "score" && q.type === "score")
    return Number.isFinite(a.score) && a.score >= q.min && a.score <= q.max;
  if (a.type !== "choice" || q.type !== "choice") return false;
  const given = a.choices.map((c) => c.id);
  const sum = a.choices.reduce((total, c) => total + c.probability, 0);
  const each = given.length === q.choices.length && q.choices.every((c) => given.includes(c.id));
  // Within 1e-6 of 1: an answer is stored as given, never renormalised.
  return each && a.choices.every((c) => probability(c.probability)) && Math.abs(sum - 1) <= 1e-6;
}

/** How `output` breaks the contract for `input`; empty when it keeps it. */
export function answerOutputProblems(input: AnswerInput, output: AnswerOutput): string[] {
  const asked = new Map(input.questions.map((q) => [q.id, q]));
  const ids = output.answers.map((a) => a.id);
  const out = repeated(ids).map((id) => `Answer ${id} repeats.`);
  for (const q of input.questions)
    if (!ids.includes(q.id)) out.push(`Question ${q.id} has no answer.`);
  for (const a of output.answers) {
    const q = asked.get(a.id);
    if (!q) out.push(`Answer ${a.id} answers no question.`);
    else if (!keeps(q, a)) out.push(`Answer ${a.id} is not of its question's type and ranges.`);
  }
  return [...out, ...recordProblems(output)];
}

/** How a model call's record breaks the contract: its model named, its usage counted, its latency a duration. */
export function recordProblems(output: {
  model?: ModelName;
  usage?: { inputUnits: number; outputUnits: number };
  latencyMs: number;
}): string[] {
  const out: string[] = [];
  if (!modelNamed(output.model)) out.push("The model is not named.");
  if (!count(output.usage?.inputUnits) || !count(output.usage?.outputUnits))
    out.push("Usage is not a count.");
  if (!(Number.isFinite(output.latencyMs) && output.latencyMs >= 0))
    out.push("The latency is not a duration.");
  return out;
}
