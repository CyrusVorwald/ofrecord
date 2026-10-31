import { randomUUID } from "node:crypto";
import {
  type Answer,
  type AnswerInput,
  type AnswerOutput,
  answerInputProblems,
  answerOutputProblems,
  descriptionProblems,
  type ModelDescription,
  type ModelName,
  type ModelPort,
  PortError,
  refuseInput,
  vendorClient,
} from "@ofrecord/ports";

/**
 * Typed decisions from an endpoint the deployment authorized, speaking the port's own types over
 * HTTP (docs/assisted-submission.md, The endpoint adapter). No error carries state text, the key,
 * or a body the endpoint sent.
 */
export interface EndpointModelOptions {
  /** `MODEL_DECISIONS_URL`, where `POST` answers. */
  url: string;
  /** The secret `model-decisions-key`, sent as a bearer token. */
  key: string;
  /**
   * The model the profile pins for the endpoint (owner, 2026-10-30; quality api C-5): what
   * `describe` answers from the start, with no call, and what every answer must name.
   */
  description: Omit<ModelDescription, "adapter">;
  /** Where a mismatch between the endpoint's model and the pinned one is logged. */
  log?: (message: string) => void;
}

/** How long a call with no limit of its own may take. */
const CALL_TIMEOUT_MS = 10_000;

const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "X-Request-Id": randomUUID(),
});

const failed = (what: string) => new PortError("provider_error", `The model endpoint ${what}.`);

/** The endpoint's client; each answer takes the port input's limit. */
const endpoint = vendorClient({ who: "model endpoint", timeoutMs: CALL_TIMEOUT_MS });

const named = (m: ModelName) => `${m.name} version ${m.version}`;

/** An answer from its declared fields alone, so nothing else the endpoint sends goes further. */
function declared(a: Answer): Answer {
  const { id } = a;
  switch (a.type) {
    case "yes_no":
      return { id, type: a.type, yes: a.yes, confidence: a.confidence };
    case "choice": {
      const choices = a.choices.map((c) => ({ id: c.id, probability: c.probability }));
      return { id, type: a.type, choices, confidence: a.confidence };
    }
    case "score":
      return { id, type: a.type, score: a.score, confidence: a.confidence };
    case "value":
      return { id, type: a.type, found: a.found, confidence: a.confidence };
    default:
      return { id, type: a.type };
  }
}

/** Answers `input`, with the latency measured here, or refuses with `timeout` or `provider_error`. */
async function post(options: EndpointModelOptions, input: AnswerInput): Promise<AnswerOutput> {
  const started = performance.now();
  const init = {
    method: "POST",
    headers: { ...headers(options.key), "Content-Type": "application/json" },
    body: JSON.stringify(input),
  };
  const answered = await endpoint.ok(options.url, init, { timeoutMs: input.timeoutMs });
  try {
    const raw = answered.json() as unknown as AnswerOutput;
    const output: AnswerOutput = {
      answers: raw.answers.map(declared),
      model: { name: raw.model?.name, version: raw.model?.version },
      usage: { inputUnits: raw.usage?.inputUnits, outputUnits: raw.usage?.outputUnits },
      latencyMs: Math.round(performance.now() - started),
    };
    if (!answerOutputProblems(input, output).length) return output;
  } catch {}
  throw failed("answered a body that is not an AnswerOutput");
}

/**
 * Built from the profile's pinned description, with no call at startup, so an endpoint that is down
 * when the process starts fails only the calls made while it is down (owner, 2026-10-30; quality
 * api C-5). Each answer must name the pinned model: one that names another is logged and refused,
 * naming both, so a Check never runs against a model nobody recorded. A pinned description the
 * port's own rules refuse, such as an answer type listed twice, refuses to build.
 */
export function endpointModel(options: EndpointModelOptions): ModelPort {
  const pinned: ModelDescription = { ...options.description, adapter: "endpoint" };
  const problems = descriptionProblems(pinned);
  if (problems.length)
    throw new PortError("invalid_input", `The profile's endpoint model: ${problems.join(" ")}`);
  return {
    describe: () => pinned,
    async answer(input) {
      refuseInput(answerInputProblems(input));
      const output = await post(options, input);
      const { name, version } = output.model;
      if (name === pinned.model.name && version === pinned.model.version) return output;
      const message = `The model endpoint answered as ${named(output.model)}, and the profile pins ${named(pinned.model)}.`;
      (options.log ?? console.error)(message);
      throw new PortError("provider_error", message);
    },
  };
}
export { type EndpointTranscriptionOptions, endpointTranscription } from "./speech.ts";
