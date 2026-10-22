import { randomUUID } from "node:crypto";
import {
  type Answer,
  type AnswerInput,
  type AnswerOutput,
  answerInputProblems,
  answerOutputProblems,
  confidenceOf,
  type ModelDescription,
  type ModelPort,
  PortError,
  type Question,
  vendorClient,
  visibleText,
} from "@ofrecord/ports";

/**
 * Typed decisions from Jev, TypeSafe AI's decision model, over `/v1/systemone`
 * (docs/assisted-submission.md, The `jev` adapter). No error carries state text, the key, or a body
 * Jev sent.
 */
export interface JevModelOptions {
  /** The secret `jev-key`, sent as a bearer token. */
  key: string;
  /** Where to call; tests only. */
  url?: string;
}

/** What the adapter calls, which the profile's allowed-service list must name (ADR 0009). */
export const JEV = { host: "api.typesafe.ai", model: "jev-1.13.0", region: "us" } as const;
/** The adapter's own version, raised by any change to the request, the mapping, or the division. */
const ADAPTER_VERSION = "a1";
/** False until the evaluation set measures this version; then the answers carry `confidenceOf`. */
const REPORTS_CONFIDENCE: boolean = false;
/** Jev's score takes 2 to 10 levels. */
const MAX_LEVELS = 10;
/** The steering probe's reserved id (docs/assisted-submission.md, Adversarial input). */
const PROBE = "steering-probe";

const description: ModelDescription = {
  adapter: "jev",
  model: { name: JEV.model, version: ADAPTER_VERSION },
  answerTypes: ["yes_no", "choice", "score"],
  reportsConfidence: REPORTS_CONFIDENCE,
  maxStateCharacters: 20_000,
};

type Score = Extract<Question, { type: "score" }>;
type Json = Record<string, unknown>;

const failed = (what: string) => new PortError("provider_error", `The Jev API ${what}.`);
const notAnAnswer = () => failed("answered a body that is not an answer");
const reported = (own: number | null) => (REPORTS_CONFIDENCE ? own : null);
/**
 * A question's place in the call, the id Jev knows it by, so no state text can name the
 * steering probe or a Check.
 */
const place = (i: number) => `q${i + 1}`;

/** A score's whole levels from min to max, or null when they are not whole or too many. */
function levels(q: Score): number[] | null {
  const n = q.max - q.min + 1;
  if (!Number.isInteger(q.min) || !Number.isInteger(q.max) || n > MAX_LEVELS) return null;
  return Array.from({ length: n }, (_, i) => q.min + i);
}

/** The question as Jev takes it, or null for one it cannot answer, which is not sent. */
function asked(q: Question): Json | null {
  const instructions = q.question;
  if (q.type === "yes_no") return { type: "noul", instructions };
  if (q.type === "choice") {
    const criteria = Object.fromEntries(q.choices.map((c) => [c.id, c.label]));
    return { type: "choice", instructions, criteria };
  }
  const range = q.type === "score" ? levels(q) : null;
  return range && { type: "score", instructions, criteria: range.map(String) };
}

/** `p`'s probabilities in the order of `keys`, which they must be keyed by exactly, and their sum. */
function distribution(p: unknown, keys: string[]): { values: number[]; sum: number } {
  const given = (p ?? {}) as Json;
  const values = keys.map((k) => given[k]);
  const each = values.every((n) => typeof n === "number" && n >= 0 && n <= 1);
  if (!each || Object.keys(given).length !== keys.length) throw notAnAnswer();
  const sum = (values as number[]).reduce((total, n) => total + n, 0);
  if (!(sum > 0)) throw notAnAnswer();
  return { values: values as number[], sum };
}

/** A choice as Jev gave it, divided by its sum (The division). */
function choiceOf(q: Extract<Question, { type: "choice" }>, a: Json): Answer {
  const ids = q.choices.map((c) => c.id);
  const { values, sum } = distribution(a.probabilities, ids);
  const choices = ids.map((id, i) => ({ id, probability: (values[i] as number) / sum }));
  const confidence = reported(confidenceOf({ type: "choice", choices }));
  return { id: q.id, type: "choice", choices, confidence };
}

/**
 * The most likely of the `sent` levels from `probabilities`, mapped back through `legend`, the
 * lower on a tie. Jev's weighted `score` and its `confidence` are never read.
 */
function scoreOf(q: Score, sent: string[], a: Json): Answer {
  const legend = (a.legend ?? {}) as Json;
  const keys = Object.keys(legend);
  if (keys.length !== sent.length || !sent.every((l) => keys.some((k) => legend[k] === l)))
    throw notAnAnswer();
  const { values, sum } = distribution(a.probabilities, keys);
  const ranked = keys
    .map((k, i) => ({ level: Number(legend[k]), p: values[i] as number }))
    .sort((x, y) => x.level - y.level);
  const top = ranked.reduce((best, l) => (l.p > best.p ? l : best));
  return { id: q.id, type: "score", score: top.level, confidence: reported(top.p / sum) };
}

/** The answer to `q` from Jev's answer `a` to the question `sent`, which must be of its type. */
function answerOf(q: Question, sent: Json, a: Json | undefined): Answer {
  if (!a || a.type !== sent.type) throw notAnAnswer();
  if (q.type === "choice") return choiceOf(q, a);
  if (q.type === "score") return scoreOf(q, sent.criteria as string[], a);
  const body = { type: "yes_no" as const, yes: a.noul as number };
  return { ...body, id: q.id, confidence: reported(confidenceOf(body)) };
}

/** Jev's reply as the port's output: every question `sent` answered by its place, and no other. */
function read(input: AnswerInput, sent: Map<string, Json>, raw: Json, latencyMs: number) {
  if (raw.model !== JEV.model) throw failed("answered for another model");
  const given = (raw.answers ?? {}) as Record<string, Json>;
  if (Object.keys(given).some((key) => !sent.has(key))) throw notAnAnswer();
  const usage = (raw.usage ?? {}) as Json;
  const output: AnswerOutput = {
    answers: input.questions.map((q, i) => {
      const question = sent.get(place(i));
      return question ? answerOf(q, question, given[place(i)]) : { id: q.id, type: "unsupported" };
    }),
    model: description.model,
    usage: { inputUnits: usage.input_tokens as number, outputUnits: usage.output_tokens as number },
    latencyMs,
  };
  if (answerOutputProblems(input, output).length) throw notAnAnswer();
  return output;
}

/**
 * Answers `input` with one call, or with none when Jev can answer none of its questions but the
 * steering probe, which is asked only beside a question.
 */
async function post(options: JevModelOptions, input: AnswerInput): Promise<AnswerOutput> {
  const started = performance.now();
  const sent = new Map<string, Json>();
  for (const [i, q] of input.questions.entries()) {
    const question = asked(q);
    if (question) sent.set(place(i), question);
  }
  if (input.questions.every((q, i) => q.id === PROBE || !sent.has(place(i)))) {
    const answers = input.questions.map((q) => ({ id: q.id, type: "unsupported" as const }));
    const usage = { inputUnits: 0, outputUnits: 0 };
    return { answers, model: description.model, usage, latencyMs: 0 };
  }
  const state = input.state.map((s) => ({
    source: s.source,
    label: s.label,
    text: visibleText(s.text),
  }));
  const init = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Request-Id": randomUUID(),
    },
    body: JSON.stringify({ state, model: JEV.model, questions: Object.fromEntries(sent) }),
  };
  const url = options.url ?? `https://${JEV.host}/v1/systemone`;
  const jev = vendorClient({ who: "Jev API", timeoutMs: input.timeoutMs });
  const answered = await jev.ok(url, init);
  try {
    return read(input, sent, answered.json(), Math.round(performance.now() - started));
  } catch (error) {
    throw error instanceof PortError ? error : notAnAnswer();
  }
}

export function jevModel(options: JevModelOptions): ModelPort {
  return {
    describe: () => description,
    async answer(input) {
      const problems = answerInputProblems(input);
      if (problems.length) throw new PortError("invalid_input", problems.join(" "));
      return post(options, input);
    },
  };
}
