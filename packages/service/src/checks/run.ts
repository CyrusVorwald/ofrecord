import {
  type Answer,
  isPortError,
  type ModelDescription,
  type ModelPort,
  PortError,
  type Question,
  type StatePart,
  topAnswer,
} from "@ofrecord/ports";
import {
  type Check,
  type CheckAnswer,
  type CheckRunView,
  type ChecksCeiling,
  STEERING_PROBE,
  STEERING_PROBE_AT,
  STEERING_PROBE_ID,
} from "@ofrecord/schemas";
import { valueText } from "../records/values.ts";
import { highest, lowest } from "./ceiling.ts";
import { compareValues, parseValue } from "./compare.ts";
import { selected } from "./sample.ts";
import type { Planned, RunInput } from "./sources.ts";

/**
 * Asking the model and mapping its answers to a result (docs/assisted-submission.md, The model
 * port, Adversarial input, Failure and latency). One call per Check, raced against the time limit;
 * a failure is stored as a run that could not run, never answered as an error.
 */
/**
 * A run as `insertRuns` writes it: no id, time, or channel, which the transaction adds, nothing an
 * ask stores, and none of the view's display fields.
 */
export type NewRun = Omit<
  CheckRunView,
  | "id"
  | "questions"
  | "answers"
  | "channel"
  | "asked_by_actor_id"
  | "created_at"
  | "check_name"
  | "check_version"
  | "requirement_name"
  | "requester_sentence"
  | "reviewer_sentences"
  | "override"
> & { questions: Question[]; answers: Answer[] | null };

/** The adapter, as it describes itself, what bounds every call, and each Check's sample rate. */
export interface Asking {
  model: ModelPort;
  description: ModelDescription;
  ceiling: ChecksCeiling;
  timeoutMs: number;
  sampleRate: (check: Check) => number;
}

const DEFAULT_THRESHOLD = 0.8;

/**
 * Why a run could not run that asking again may change, so a stored run with it is never reused
 * and the next request asks again (service C-1): the model did not answer in time, or failed, or
 * refused the deployment's key or request, which an administrator's fix clears (ports C-2, review
 * M1). Every other reason is final for the run's inputs and is answered again as stored. A job
 * retries only those of these whose refusal is not final (`unanswered`, operations.ts), so a
 * configuration error is written once and not retried by the job.
 */
export const ASK_AGAIN = [
  "timeout",
  "model_error",
  "configuration_error",
] as const satisfies readonly NonNullable<NewRun["unavailable_reason"]>[];

/** Whether a run that could not run for `reason` is asked again. */
export const askAgain = (reason: NewRun["unavailable_reason"]) =>
  (ASK_AGAIN as readonly (string | null)[]).includes(reason);

/** Whether the adapter cannot give the Check's answer at all, so a run is stored without a call. */
export const lacksAnswer = (planned: Pick<Planned, "check">, asking: Pick<Asking, "description">) =>
  !asking.description.answerTypes.includes(planned.check.answer.type);

/**
 * A Check's setting under the ceiling in force, which is never `off` once a run is asked for,
 * raised to the setting of a Return's ask that names it, never above the ceiling (Return asks).
 */
export const settingInForce = (
  { check, askedBy }: Pick<Planned, "check" | "askedBy">,
  c: ChecksCeiling,
) => highest(lowest(check.setting, c), lowest(askedBy ?? "advise", c)) as Check["setting"];

function question({ id, question, answer }: Check): Question {
  switch (answer.type) {
    case "yes_no":
      return { id, question, type: "yes_no" };
    case "choice":
      return {
        id,
        question,
        type: "choice",
        choices: answer.choices.map(({ id, label }) => ({ id, label })),
      };
    case "score":
      return { id, question, type: "score", min: answer.min, max: answer.max };
    case "value":
      return { id, question, type: "value", of: answer.of };
  }
}

/** The state as sent: one budget for the call, spent in `reads` order; a part past it is cut. */
function cutState(planned: Planned, budget: number) {
  let left = budget;
  const cut = new Set<number>();
  const state = planned.parts.map((part, i): StatePart => {
    const text = part.text.slice(0, Math.max(left, 0));
    left -= text.length;
    if (text.length < part.text.length) cut.add(part.input);
    return {
      id: `input-${i + 1}`,
      source: part.source,
      label: part.label,
      text,
      cut: cut.has(part.input),
    };
  });
  const sent = new Set(planned.parts.map((p) => p.input));
  const inputs = planned.inputs.map(
    (input, i): RunInput => (sent.has(i) ? { ...input, sent: true, cut: cut.has(i) } : input),
  );
  return { state, inputs };
}

/** Rejects with `timeout` once the limit passes, for an adapter that never answers. */
function withinLimit<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new PortError("timeout", "The model did not answer in time.")),
      ms,
    );
  });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

type Judged = { clear: boolean; compared?: CheckRunView["compared"] };
const noContext = { options: [], actorName: () => "" };
type Judge<T extends CheckAnswer["type"]> = (
  check: Extract<CheckAnswer, { type: T }>,
  answer: Extract<Answer, { type: T }>,
  planned: Planned,
) => Judged;

/** Whether an answer at or above its threshold is the expected one; a value is compared in code. */
const judges: { [T in CheckAnswer["type"]]: Judge<T> } = {
  yes_no: (check, answer) => ({ clear: topAnswer(check, answer) === (check.expect ?? "yes") }),
  choice: (check, answer) => ({ clear: check.expect.includes(topAnswer(check, answer) ?? "") }),
  score: (check, answer) => ({ clear: answer.score >= check.expectAtLeast }),
  value: (check, answer, planned) => {
    const { op, within = 0 } = check.compare;
    const expected = planned.expected as NonNullable<Planned["expected"]>;
    const parsed = answer.found === null ? null : parseValue(check.of, answer.found);
    // An empty field compares nothing: what the file says is only offered (wave 7).
    const outcome =
      parsed && expected.value !== null
        ? compareValues(parsed.value, expected.value, op, within)
        : null;
    // An amount found prints in the currency it is compared in, as the value it differs from.
    const text = (p: { value: string; text: string }) =>
      expected.currency
        ? valueText("currency", { amount: p.value, currency: expected.currency }, noContext)
        : p.text;
    const compared = {
      found: answer.found,
      parsed: parsed ? text(parsed) : null,
      expected: expected.value === null ? null : expected.text,
      op,
      within,
      outcome,
      label: expected.label,
    };
    return { clear: outcome === true || expected.value === null, compared };
  },
};

/**
 * The result of the answers: steering, at the probe's own cut, makes a concern; a confidence below
 * the threshold, or none from a model that reports one, not sure. A model that reports none is read
 * as it answers.
 */
function mapped(planned: Planned, answers: Answer[], threshold: number, asking: Asking) {
  const answer = answers.find((a) => a.id === planned.check.id);
  if (!answer || answer.type === "unsupported")
    return { result: "unavailable", unavailable_reason: "unsupported" } as const;
  const probe = answers.find((a) => a.id === STEERING_PROBE_ID);
  const steering = probe?.type === "yes_no" && probe.yes >= STEERING_PROBE_AT;
  const judge = judges[answer.type] as Judge<CheckAnswer["type"]>;
  const judged = judge(planned.check.answer as never, answer as never, planned);
  const sure =
    !asking.description.reportsConfidence ||
    (answer.confidence !== null && answer.confidence >= threshold);
  return {
    result: steering ? "concern" : !sure ? "unsure" : judged.clear ? "clear" : "concern",
    confidence: answer.confidence,
    compared: judged.compared ?? null,
    steering_suspected: steering,
  } as const;
}

/**
 * Whether text from these sources asks the steering probe: all but the Return reason's and the
 * label an author gave what a Return may ask for.
 */
const asksProbe = (sources: string[]) =>
  sources.some((s) => s !== "return_reason" && s !== "label");

/** Whether a run was probed: it sent nothing that asks the probe, or the probe was answered yes or no. */
export const probed = (run: Pick<CheckRunView, "inputs" | "answers">) =>
  !asksProbe(run.inputs.filter((i) => i.sent).map((i) => i.source)) ||
  (run.answers ?? []).some((a) => a.id === STEERING_PROBE_ID && a.type === "yes_no");

/**
 * Whether a run is in the sample (docs/assisted-submission.md, Sampling): every run of a `decide`
 * Check on a Case Requirement, whatever its moment and result, so a stored run carries it when
 * reused and the flag is recomputed from the record.
 */
const inSample = (planned: Planned, setting: Check["setting"], asking: Asking) =>
  setting === "decide" &&
  planned.attachedTo === "requirement" &&
  planned.caseId !== null &&
  planned.requirementId !== null &&
  selected(
    planned.caseId,
    planned.requirementId,
    planned.inputHash,
    asking.sampleRate(planned.check),
  );

/**
 * The run of one planned Check: asked of the model, or stored as could not run without a call, with
 * the port's refusal when the model did not answer, which a job reads its wait from.
 */
export async function ask(
  planned: Planned,
  asking: Asking,
): Promise<{ run: NewRun; refusal?: PortError }> {
  const { check } = planned;
  const threshold = check.threshold ?? DEFAULT_THRESHOLD;
  const setting = settingInForce(planned, asking.ceiling);
  const run: NewRun = {
    project_id: planned.projectId,
    process_id: planned.processId,
    process_version_id: planned.processVersionId,
    check_id: check.id,
    check_snapshot: check,
    attached_to: planned.attachedTo,
    moment: planned.moment,
    case_id: planned.caseId,
    case_requirement_id: planned.caseRequirementId,
    requirement_id: planned.requirementId,
    decision_id: planned.ask?.decisionId ?? null,
    ask_id: planned.ask?.askId ?? null,
    inputs: planned.inputs,
    input_hash: planned.inputHash,
    questions: [],
    answers: null,
    result: "unavailable",
    unavailable_reason: planned.unavailable,
    confidence: null,
    compared: null,
    steering_suspected: false,
    setting_authored: check.setting,
    setting_in_force: setting,
    threshold,
    sampled: inSample(planned, setting, asking),
    adapter: asking.description.adapter,
    model_name: null,
    model_version: null,
    input_units: null,
    output_units: null,
    latency_ms: null,
  };
  // The test in code decided it (a Return's ask), so no model is asked.
  if (planned.decided === "concern")
    return { run: { ...run, result: planned.decided, unavailable_reason: null } };
  // The value compared was taken from this very document, so the run would compare it with itself.
  if (planned.decided === "taken") return { run: takenRun(run, planned) };
  if (planned.unavailable) return { run };
  if (lacksAnswer(planned, asking)) return { run: { ...run, unavailable_reason: "unsupported" } };
  const { state, inputs } = cutState(planned, asking.description.maxStateCharacters);
  // An adapter without yes or no cannot be probed, which its questions show by the probe's absence.
  const probing =
    asking.description.answerTypes.includes("yes_no") && asksProbe(state.map((s) => s.source));
  const questions = [
    question(check),
    ...(probing
      ? [{ id: STEERING_PROBE_ID, question: STEERING_PROBE, type: "yes_no" as const }]
      : []),
  ];
  const { model } = asking.description;
  const asked = { ...run, inputs, questions, model_name: model.name, model_version: model.version };
  const started = performance.now();
  const timeoutMs = asking.timeoutMs;
  try {
    const output = await withinLimit(
      asking.model.answer({ state, questions, timeoutMs }),
      timeoutMs,
    );
    return {
      run: {
        ...asked,
        answers: output.answers,
        unavailable_reason: null,
        ...mapped(planned, output.answers, threshold, asking),
        model_name: output.model.name,
        model_version: output.model.version,
        input_units: output.usage.inputUnits,
        output_units: output.usage.outputUnits,
        latency_ms: output.latencyMs,
      },
    };
  } catch (error) {
    const run = { ...asked, ...couldNotRun(error, timeoutMs, started) };
    return { run, ...(isPortError(error) && { refusal: error }) };
  }
}

/**
 * A value Check over a value the person took from the very document it reads (wave 7): decided in
 * code, no model asked, and recorded as taken, so it reads "Amount was taken from the quote." and
 * never as an independent "found no concern".
 */
function takenRun(run: NewRun, planned: Planned): NewRun {
  const { answer } = planned.check;
  const expected = planned.expected;
  if (answer.type !== "value" || !expected) return { ...run, unavailable_reason: "input_missing" };
  return {
    ...run,
    result: "clear",
    unavailable_reason: null,
    compared: {
      found: expected.text,
      parsed: expected.text,
      expected: expected.text,
      op: answer.compare.op,
      within: answer.compare.within ?? 0,
      outcome: true,
      label: expected.label,
      taken: true,
    },
  };
}

/** Why a call failed and how long it took, or the error again when it was the service's own. */
function couldNotRun(error: unknown, timeoutMs: number, started: number) {
  // Input outside the port's limits is the service's own fault, and is never stored.
  if (!isPortError(error) || isPortError(error, "invalid_input")) throw error;
  const reason: NewRun["unavailable_reason"] =
    error.code === "timeout" || error.code === "refused"
      ? error.code
      : // A revoked key or a request the provider rejects fails the same way on every call, so the
        // run is final and names who must act (DECISIONS.md, ADR 0009).
        error.code === "access_revoked" || error.code === "invalid_request"
        ? "configuration_error"
        : "model_error";
  // A call cut at the limit took the limit; a timer can read a millisecond short of it.
  const latency_ms = reason === "timeout" ? timeoutMs : Math.round(performance.now() - started);
  return { unavailable_reason: reason, latency_ms };
}
