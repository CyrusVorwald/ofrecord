import { randomUUID } from "node:crypto";
import {
  type Answer,
  type AnswerInput,
  type AnswerOutput,
  answerInputProblems,
  answerOutputProblems,
  descriptionProblems,
  type ModelDescription,
  type ModelPort,
  PortError,
} from "@ofrecord/ports";

/**
 * Typed decisions from an endpoint the deployment authorized, speaking the port's own types over
 * HTTP (docs/assisted-submission.md, The endpoint adapter). No error carries state text, the key,
 * or a body the endpoint sent.
 */
export interface EndpointModelOptions {
  /** `MODEL_DECISIONS_URL`: `GET` describes the model, `POST` answers. */
  url: string;
  /** The secret `model-decisions-key`, sent as a bearer token. */
  key: string;
  /** Where the reason goes when the describing `GET` fails. */
  log?: (message: string) => void;
}

/** The most an answer's body may hold. */
const MAX_BODY_BYTES = 1024 * 1024;
/** How long the describing `GET` at startup may take. */
const DESCRIBE_TIMEOUT_MS = 10_000;

const headers = (key: string) => ({
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "X-Request-Id": randomUUID(),
});

const failed = (what: string) => new PortError("provider_error", `The model endpoint ${what}.`);

/** The body as text, refused past `MAX_BODY_BYTES`; the request's signal still applies. */
async function cappedText(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw failed("answered a body over 1 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One request's body, or a `PortError` naming what happened: never the body, the key, or the
 * state.
 */
async function call(url: string, init: RequestInit, timeoutMs: number): Promise<string> {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw failed(`answered ${response.status}`);
    }
    return await cappedText(response);
  } catch (error) {
    if (error instanceof PortError) throw error;
    if ((error as Error).name === "TimeoutError")
      throw new PortError("timeout", `The model endpoint did not answer within ${timeoutMs} ms.`);
    if (String((error as Error).cause).includes("redirect")) throw failed("redirected");
    throw failed("could not be reached");
  }
}

/** The body's description from its declared fields alone. */
async function describeModel(options: EndpointModelOptions): Promise<ModelDescription> {
  const text = await call(options.url, { headers: headers(options.key) }, DESCRIBE_TIMEOUT_MS);
  try {
    const d = JSON.parse(text);
    const description: ModelDescription = {
      adapter: "endpoint",
      model: { name: d.model?.name, version: d.model?.version },
      answerTypes: d.answerTypes,
      reportsConfidence: d.reportsConfidence,
      maxStateCharacters: d.maxStateCharacters,
    };
    if (!descriptionProblems(description).length) return description;
  } catch {}
  throw failed("answered a body that is not a ModelDescription");
}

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
  const text = await call(options.url, init, input.timeoutMs);
  try {
    const raw = JSON.parse(text);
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
 * Built at startup with one describing `GET`. When it fails, the reason is logged and the answer is
 * null: the process starts with typed decisions absent, and a restart brings them back.
 */
export async function endpointModel(options: EndpointModelOptions): Promise<ModelPort | null> {
  let described: ModelDescription;
  try {
    described = await describeModel(options);
  } catch (error) {
    (options.log ?? console.error)(
      `Typed decisions are unavailable until a restart. ${(error as Error).message}`,
    );
    return null;
  }
  return {
    describe: () => described,
    async answer(input) {
      const problems = answerInputProblems(input);
      if (problems.length) throw new PortError("invalid_input", problems.join(" "));
      return post(options, input);
    },
  };
}
