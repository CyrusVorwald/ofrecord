import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import {
  type Answer,
  type AnswerBody,
  answerInputProblems,
  answerOutputProblems,
  characterUsage,
  deadlineSignal,
  defaultAnswer,
  descriptionProblems,
  type ModelDescription,
  type ModelPort,
  PortError,
  type Question,
  refuseInput,
  type StatePart,
} from "@ofrecord/ports";

/**
 * The committed answers the `fixture` adapter replays (docs/assisted-submission.md, The fixture
 * adapter): for each question, the first entry matching by state hash, then by words the state
 * contains, then by the question id alone, else the default for its answer type.
 */
export interface FixtureFile {
  describe: Omit<ModelDescription, "adapter" | "model">;
  model: { name: string; version: string };
  defaults: {
    yes_no: { yes: number; confidence: number };
    /** The first choice's probability; the rest share what is left. */
    choice: { first: number; confidence: number };
    /** The top of the range. */
    score: { confidence: number };
    /** The first amount, number, or date written in the state, as written. */
    value: { confidence: number };
  };
  entries: FixtureEntry[];
}

interface FixtureEntry {
  question: string;
  /** `stateHash` of the state the entry answers exactly. */
  state?: string;
  /** Words that must each appear, ignoring case, in some state text, or in the part of that label. */
  contains?: (string | { label: string; contains: string[] })[];
  answer: AnswerBody;
}

/** SHA-256 in hex over the JSON of the state parts' texts in order. */
export const stateHash = (state: StatePart[]): string =>
  createHash("sha256")
    .update(JSON.stringify(state.map((p) => p.text)))
    .digest("hex");

const number = /-?\d[\d,]*(?:\.\d+)?/;
/** Tried in order; an amount with a currency sign or a thousands separator before any number. */
const valuePatterns = {
  number: [number],
  amount: [/[$€£]\s?-?\d[\d,]*(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?/, number],
  date: [
    /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{4}/i,
  ],
};

/** The first value of its kind written in the state, as written, or null. */
function firstValue(of: keyof typeof valuePatterns | "text", state: StatePart[]): string | null {
  // A name is the document's first sentence, as a quote opens with its vendor's name.
  if (of === "text") {
    const doc = state.find((p) => p.source === "document_text");
    return doc ? (/^\s*([^.\n]{2,80})[.\n]/.exec(doc.text)?.[1]?.trim() ?? null) : null;
  }
  for (const pattern of valuePatterns[of])
    for (const part of state) {
      const found = pattern.exec(part.text);
      if (found) return found[0];
    }
  return null;
}

/** Whether each item is in some part's text, or in the text of the part with its label, ignoring case. */
const holds = (state: StatePart[], contains: NonNullable<FixtureEntry["contains"]>) =>
  contains.every((c) => {
    const [parts, words] =
      typeof c === "string" ? [state, [c]] : [state.filter((p) => p.label === c.label), c.contains];
    return words.every((w) => parts.some((p) => p.text.toLowerCase().includes(w.toLowerCase())));
  });

function lookup(file: FixtureFile, q: Question, state: StatePart[]): AnswerBody {
  const mine = file.entries.filter((e) => e.question === q.id && e.answer.type === q.type);
  const hash = stateHash(state);
  const match =
    mine.find((e) => e.state === hash) ??
    mine.find((e) => e.state === undefined && e.contains && holds(state, e.contains)) ??
    mine.find((e) => e.state === undefined && e.contains === undefined);
  const d = file.defaults;
  if (match) return match.answer;
  if (q.type === "value")
    return { type: "value", found: firstValue(q.of, state), confidence: d.value.confidence };
  return defaultAnswer(
    q,
    q.type === "choice" ? d.choice.first : d.yes_no.yes,
    d[q.type].confidence,
  );
}

export interface FixtureModelOptions {
  /** The answers file's path, read once, or its contents. */
  source: string | FixtureFile;
  /** How long each answer takes; the time limit still applies. */
  latencyMs?: number;
}

/**
 * Waits `latencyMs`, or refuses with `timeout` as soon as `deadline` ends, at once when it already
 * has, as a provider that answers late would. The wait leaves no listener on the signal behind it.
 */
export async function answerAfter(latencyMs: number, deadline: AbortSignal): Promise<void> {
  try {
    await wait(latencyMs, undefined, { signal: deadline });
  } catch {
    throw new PortError("timeout", "The model did not answer in time.");
  }
}

/**
 * Typed decisions replayed from a committed file, for dev and the browser tests. An answer that
 * breaks the contract is a model error naming the question, so a bad file fails loudly.
 */
export async function fixtureModel(options: FixtureModelOptions): Promise<ModelPort> {
  const { source, latencyMs = 0 } = options;
  const file: FixtureFile =
    typeof source === "string" ? JSON.parse(await readFile(source, "utf8")) : source;
  const description: ModelDescription = { adapter: "fixture", ...file.describe, model: file.model };
  const problems = descriptionProblems(description);
  if (problems.length)
    throw new Error(`The model answers file's describe is not valid. ${problems.join(" ")}`);
  return {
    describe: () => description,
    async answer(input) {
      refuseInput(answerInputProblems(input));
      await answerAfter(latencyMs, deadlineSignal(input.timeoutMs));
      const answers = input.questions.map((q): Answer => {
        if (!description.answerTypes.includes(q.type)) return { id: q.id, type: "unsupported" };
        const body = lookup(file, q, input.state);
        const confidence =
          description.reportsConfidence && "confidence" in body ? (body.confidence ?? null) : null;
        return { ...body, id: q.id, confidence } as Answer;
      });
      const output = {
        answers,
        model: description.model,
        usage: characterUsage(input, answers.length),
        latencyMs,
      };
      const broken = answerOutputProblems(input, output);
      // A model error, so the last attempt stores a run that could not run.
      if (broken.length)
        throw new PortError(
          "provider_error",
          `The model answers file breaks the contract. ${broken.join(" ")}`,
        );
      return output;
    },
  };
}
