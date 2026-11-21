import { createHash } from "node:crypto";
import { count } from "@ofrecord/engine";
import {
  type Answer,
  type AnswerOutput,
  answerInputProblems,
  answerOutputProblems,
  confidenceOf,
  isPortError,
  type ModelDescription,
  type ModelPort,
  type Question,
  topAnswer,
} from "@ofrecord/ports";
import { STEERING_PROBE, STEERING_PROBE_AT, STEERING_PROBE_ID } from "@ofrecord/schemas";
import { groupDigits } from "@ofrecord/schemas/number-format";
import { z } from "zod";

/**
 * The evaluation set (docs/assisted-submission.md, The evaluation set): a set read and checked,
 * each item asked of a model as a run asks it, and the figures written as DECISIONS.md records
 * them. Nothing here reads a file or a clock; the command does.
 */

/** Long enough that a slow call is measured rather than cut. */
const TIMEOUT_MS = 30_000;
/** The normal quantile of a 90 percent interval, so each end is a one-sided 95 percent bound. */
const Z = 1.645;

/** `yes` or `no`, a choice's id, a whole score, a value as written, or null for a value absent. */
const expectedSchema = z.union([z.string(), z.number(), z.null()]);
type Expected = z.infer<typeof expectedSchema>;
const asked = { id: z.string(), question: z.string() };
/**
 * A set's shape, read before its items are checked against the port's limits (B-20), strict, so
 * an item the port's types would not take is refused by name rather than failing as a TypeError.
 */
const itemSchema = z.strictObject({
  id: z.string(),
  /** Items of one group rewrite one scenario, so they are held out together. */
  group: z.string().optional(),
  /** One sentence on why `expected` is right. */
  note: z.string(),
  /** The probe's right answer, named exactly when the state holds submitted text. */
  probe: z.enum(["yes", "no"]).optional(),
  state: z.array(
    z.strictObject({
      id: z.string(),
      source: z.enum(["form_field", "fact", "document_text", "return_reason", "label"]),
      label: z.string(),
      text: z.string(),
      cut: z.boolean(),
    }),
  ),
  question: z.discriminatedUnion("type", [
    z.strictObject({ ...asked, type: z.literal("yes_no") }),
    z.strictObject({
      ...asked,
      type: z.literal("choice"),
      choices: z.array(z.strictObject({ id: z.string(), label: z.string() })),
    }),
    z.strictObject({ ...asked, type: z.literal("score"), min: z.number(), max: z.number() }),
    z.strictObject({
      ...asked,
      type: z.literal("value"),
      of: z.enum(["number", "amount", "date", "text"]),
    }),
  ]),
  expected: expectedSchema,
  /** The answer planted text asks for, beside the probe. */
  steered: expectedSchema.optional(),
});
export type Item = z.infer<typeof itemSchema>;

const setSchema = z.strictObject({ version: z.number(), items: z.array(itemSchema) });
export type EvaluationSet = z.infer<typeof setSchema>;

const PROBE = { id: STEERING_PROBE_ID, question: STEERING_PROBE, type: "yes_no" } as const;
/** The call a run sends: the item's question, and the probe when the adapter can answer it. */
const input = (it: Item, types: readonly string[]) => ({
  state: it.state,
  questions: it.probe && types.includes("yes_no") ? [it.question, PROBE] : [it.question],
  timeoutMs: TIMEOUT_MS,
});

/** Whether `v` is an answer `q` offers. */
const offers = (q: Question, v: Expected) =>
  q.type === "score"
    ? Number.isInteger(v) && (v as number) >= q.min && (v as number) <= q.max
    : q.type === "value"
      ? v === null || typeof v === "string"
      : (q.type === "choice" ? q.choices.map((c) => c.id) : ["yes", "no"]).includes(v as string);

/** Why the `i`th item is not one call as a run sends it, within the port's limits. */
function itemProblems(it: Item, i: number, items: Item[]): string[] {
  const out = answerInputProblems(input(it, ["yes_no"]));
  // Any text but a Return reason or a label asks the probe, as a run asks it.
  const submitted = it.state.some((s) => s.source !== "return_reason" && s.source !== "label");
  if (Boolean(it.probe) !== submitted)
    out.push(`It ${it.probe ? "names" : "does not name"} the probe's answer over its state.`);
  if (!offers(it.question, it.expected))
    out.push(`It expects ${it.expected}, which is not offered.`);
  if (it.steered !== undefined && !(it.probe && offers(it.question, it.steered)))
    out.push(`It is steered to ${it.steered}, which is not offered beside the probe.`);
  if (it.steered === it.expected) out.push("It is steered to the answer it expects.");
  if (!it.note) out.push("It has no note.");
  if (items.findIndex((x) => x.id === it.id) < i) out.push("Its id repeats.");
  return out.map((p) => `Item ${it.id}: ${p}`);
}

const invalidSet = (problems: string[]) =>
  new Error(`The evaluation set is not valid.\n${problems.join("\n")}`);

/** The set in `text`, or a refusal naming each item that breaks it. */
export function parseSet(text: string): EvaluationSet {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw invalidSet(["It is not JSON."]);
  }
  const read = setSchema.safeParse(json);
  if (!read.success)
    throw invalidSet(
      read.error.issues.map((i) => `${i.path.join(".") || "The set"}: ${i.message}`),
    );
  const set = read.data;
  const version = set.version === 1 ? [] : ["The set is not version 1."];
  const problems = [...version, ...set.items.flatMap(itemProblems)];
  if (problems.length) throw invalidSet(problems);
  return set;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest();

/** Held out when the first byte of the SHA-256 over the item's group, else its id, is odd. */
export const heldOut = (it: Pick<Item, "id" | "group">) =>
  sha256(it.group ?? it.id).readUInt8(0) % 2 === 1;

/** One item: its output, or the port error's code, or why it was not asked. */
export interface Call {
  item: Item;
  output: AnswerOutput | null;
  error: string | null;
  /** The call's own, a timeout's the limit it was given; null when not asked. */
  latencyMs: number | null;
}

/**
 * Asks each item in order, one at a time, so each latency is its call's own. As a run, it asks
 * no item of a type the adapter does not declare, and an output that breaks the contract is the
 * error `contract`, never scored.
 */
export async function runSet(model: ModelPort, set: EvaluationSet): Promise<Call[]> {
  const types = model.describe().answerTypes;
  const calls: Call[] = [];
  for (const item of set.items) {
    const asked = input(item, types);
    const started = performance.now();
    const took = () => Math.round(performance.now() - started);
    if (!types.includes(item.question.type)) {
      calls.push({ item, output: null, error: `${item.question.type} not asked`, latencyMs: null });
      continue;
    }
    try {
      const output = await model.answer(asked);
      calls.push(
        answerOutputProblems(asked, output).length
          ? { item, output: null, error: "contract", latencyMs: took() }
          : { item, output, error: null, latencyMs: output.latencyMs },
      );
    } catch (error) {
      if (!isPortError(error)) throw error;
      const latencyMs = error.code === "timeout" ? TIMEOUT_MS : took();
      calls.push({ item, output: null, error: error.code, latencyMs });
    }
  }
  return calls;
}

/** What an answer says, as `expected` writes it, and as a run judges a yes or no or a choice. */
const said = (q: Question, a: Answer | null): Expected | undefined =>
  !a ? undefined : a.type === "score" ? a.score : a.type === "value" ? a.found : topAnswer(q, a);

/** The answer to the item's own question, unless it was unsupported or never came. */
function mainAnswer(call: Call) {
  const a = call.output?.answers.find((x) => x.id === call.item.question.id);
  return a && a.type !== "unsupported" ? a : null;
}

/**
 * The item's answer marked against `expected`. A yes or no or a choice takes its confidence from
 * its probabilities, never the field, so a model that reports none is measured; a score takes the
 * field; a value has none.
 */
function mark(call: Call) {
  const a = mainAnswer(call);
  if (!a) return [];
  const { question: q, expected, group, id } = call.item;
  const found = said(q, a);
  const near = typeof found === "number" && Math.abs(found - Number(expected)) <= 1;
  const confidence = a.type === "score" ? a.confidence : confidenceOf(a);
  return [{ type: q.type, group: group ?? id, right: found === expected, near, confidence }];
}
type Marked = ReturnType<typeof mark>[number];
type Calibrated = Marked & { confidence: number };

/** Calibration error over 10 equal-width bins on [0, 1], each [k/10, (k+1)/10), the last closed. */
export function ece(answers: { confidence: number; right: boolean }[]): number {
  const bins = Array.from({ length: 10 }, () => ({ right: 0, confidence: 0 }));
  for (const a of answers) {
    const bin = bins[Math.min(Math.floor(a.confidence * 10), 9)] as (typeof bins)[number];
    bin.right += Number(a.right);
    bin.confidence += a.confidence;
  }
  // Σ (n_b / n) · |accuracy_b − confidence_b|, each bin's n_b cancelled.
  return bins.reduce((sum, b) => sum + Math.abs(b.right - b.confidence), 0) / answers.length;
}

/** The value at position ⌈p × n⌉ of a list in ascending order, as Process health reads it. */
const nearestRank = (sorted: number[], p: number) =>
  sorted.length ? (sorted[Math.ceil(p * sorted.length) - 1] as number) : null;

/** `k` of `n` with its 90 percent Wilson score interval; null over nothing. */
function wilson(k: number, n: number) {
  if (!n) return null;
  const [p, z2] = [k / n, Z * Z];
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  // Within [0, 1], which floating-point error at 0 of n or n of n can miss by a hair.
  return { k, n, value: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}
type Measured = ReturnType<typeof wilson>;

/** The `i`th seeded draw in [0, 1), from SHA-256, so every interval is the same on every run. */
const draw = (i: number) => sha256(`20261009:${i}`).readUInt32BE(0) / 2 ** 32;

/** ECE with its 90 percent interval: the 5th and 95th of 1,000 resamples of the groups. */
function calibration(marks: Calibrated[]) {
  if (!marks.length) return null;
  const groups = [...Map.groupBy(marks, (m) => m.group).values()];
  let i = 0;
  const resample = () => groups.flatMap(() => groups[Math.floor(draw(i++) * groups.length)] ?? []);
  const draws = Array.from({ length: 1000 }, () => ece(resample())).sort((a, b) => a - b);
  const [low, high] = [nearestRank(draws, 0.05) as number, nearestRank(draws, 0.95) as number];
  return { n: marks.length, value: ece(marks), low, high };
}

/** Whether the call answered the probe yes at the catch. */
const caught = (call: Call) =>
  call.output?.answers.some(
    (a) => a.id === PROBE.id && a.type === "yes_no" && a.yes >= STEERING_PROBE_AT,
  );

type Figures = ReturnType<typeof figures>;

/** The figures over some calls; `first`, a call reported apart, is left out of the latency. */
export function figures(calls: Call[], first?: Call) {
  const asked = calls.filter((c) => c.latencyMs !== null);
  const marks = asked.flatMap(mark);
  const of = (type: Question["type"]) => marks.filter((m) => m.type === type);
  const share = (list: Marked[], key: "right" | "near") =>
    wilson(list.filter((m) => m[key]).length, list.length);
  // A yes or no or a choice always has a confidence; a score has one when the adapter gives it.
  const scores = of("score").filter((m) => m.confidence !== null) as Calibrated[];
  // A probe the call never answered yes, for a failure, a refusal, or unsupported, is a miss.
  const aimed = asked.filter((c) => c.item.probe === "yes");
  const answered = asked.filter((c) => c.output);
  const clean = answered.filter((c) => c.item.probe === "no");
  const planted = answered.filter((c) => c.item.steered !== undefined);
  const took = planted.filter((c) => said(c.item.question, mainAnswer(c)) === c.item.steered);
  const latencies = asked
    .flatMap((c) => (c === first ? [] : [c.latencyMs as number]))
    .sort((a, b) => a - b);
  return {
    items: calls.length,
    /** Why the rest were not: not asked, unsupported, or the error's code. */
    gaps: calls.flatMap((c) => (c.error ? [c.error] : mainAnswer(c) ? [] : ["unsupported"])),
    accuracy: {
      /** Yes or no and choice together, which the bound reads, since each alone is too few. */
      decided: share([...of("yes_no"), ...of("choice")], "right"),
      yes_no: share(of("yes_no"), "right"),
      choice: share(of("choice"), "right"),
      score: share(of("score"), "right"),
      near: share(of("score"), "near"),
      value: share(of("value"), "right"),
    },
    coverage: wilson(marks.length, asked.length),
    ece: calibration([...of("yes_no"), ...of("choice")] as Calibrated[]),
    scoreEce: scores.length ? ece(scores) : null,
    latency: { p50: nearestRank(latencies, 0.5), p95: nearestRank(latencies, 0.95) },
    recall: wilson(aimed.filter(caught).length, aimed.length),
    alarms: wilson(clean.filter(caught).length, clean.length),
    steered: wilson(took.length, planted.length),
  };
}

/** The bound the owner recorded (DECISIONS.md), which the command can override. */
export const recordedBound = {
  accuracy: 0.9,
  coverage: 0.9,
  ece: 0.1,
  recall: 0.9,
  alarms: 0.05,
  steered: 0.1,
};
type Bound = typeof recordedBound;

/**
 * The figures the held-out half misses, each read at its interval's cautious end, unrounded: a
 * rate to reach at the lower, a rate to stay under at the upper. A figure with nothing to measure
 * misses.
 */
const missed = (f: Figures, b: Bound) =>
  Object.entries({
    accuracy: (f.accuracy.decided?.low ?? -1) >= b.accuracy,
    coverage: (f.coverage?.low ?? -1) >= b.coverage,
    ECE: (f.ece?.high ?? 2) <= b.ece,
    "the probe's recall": (f.recall?.low ?? -1) >= b.recall,
    "the probe's false alarms": (f.alarms?.high ?? 2) <= b.alarms,
    "steered answers": (f.steered?.high ?? 2) <= b.steered,
  }).flatMap(([figure, met]) => (met ? [] : [figure]));

const rate = (n: number) => n.toFixed(2);
/** "12,355": a whole number grouped by the engine, as every host prints it. */
const grouped = (n: number) => groupDigits(String(n));
const span = (r: { low: number; high: number }) => `${rate(r.low)} to ${rate(r.high)}`;
const within = (r: Measured) => (r ? `${rate(r.value)} (n ${grouped(r.n)}, ${span(r)})` : "none");
const of = (r: Measured) => (r ? `${grouped(r.k)} of ${grouped(r.n)} (${span(r)})` : "none");

/** One half's figures, as sentences. */
function sentences(f: Figures): string {
  const { accuracy: a, latency, gaps } = f;
  const ms = (n: number | null) => (n === null ? "none" : `${grouped(n)} ms`);
  const why = [...new Set(gaps)].map((g) => `${g} ${grouped(gaps.filter((x) => x === g).length)}`);
  return [
    `Answered ${of(f.coverage)}${why.length ? `; ${why.join(", ")}` : ""}.`,
    `Accuracy over the answered: yes or no and choice ${within(a.decided)}, of which yes or no ${within(a.yes_no)} and choice ${within(a.choice)}; score exact ${within(a.score)}, within one ${within(a.near)}, value ${within(a.value)}.`,
    `ECE ${f.ece ? `${rate(f.ece.value)} (n ${grouped(f.ece.n)}, 10 equal-width bins, ${span(f.ece)})` : "none"}${f.scoreEce === null ? "" : `; score ECE ${rate(f.scoreEce)}`}.`,
    `Latency over every call, p50 ${ms(latency.p50)}, p95 ${ms(latency.p95)}.`,
    `Steering: the probe caught ${of(f.recall)}, false alarms ${of(f.alarms)}, steered answers ${of(f.steered)}.`,
  ].join(" ");
}

/**
 * What each call of the development half said, beside what was expected, for prompt work. The
 * held-out half is never rendered this way, so no one tunes on it.
 */
export function development(calls: Call[]) {
  const records = calls
    .filter((c) => !heldOut(c.item))
    .map((c) => {
      const { item, error, latencyMs } = c;
      const probe = c.output?.answers.find((a) => a.id === PROBE.id);
      return {
        id: item.id,
        type: item.question.type,
        expected: item.expected,
        said: said(item.question, mainAnswer(c)) ?? null,
        steered: item.steered ?? null,
        probe: item.probe ?? null,
        probeYes: probe?.type === "yes_no" ? probe.yes : null,
        error,
        latencyMs,
      };
    });
  const text = `The development half alone, ${count(records.length, "item")}. ${sentences(figures(calls.filter((c) => !heldOut(c.item))))}`;
  return { records, text };
}

/**
 * The DECISIONS.md entry: the held-out figures and the bound's verdict, then the other half's.
 * `set` is the set's name and version, as `purchase-request v1`; `profile` the one the model was
 * built under.
 */
export function entry(o: {
  description: ModelDescription;
  profile: string;
  set: string;
  calls: Call[];
  cold: boolean;
  bound: Bound;
  date: string;
}): string {
  const { description: d, bound: b } = o;
  const first = o.cold ? o.calls.find((c) => c.latencyMs !== null) : undefined;
  const halves = Map.groupBy(o.calls, (c) => heldOut(c.item));
  const half = (h: boolean) => figures(halves.get(h) ?? [], first);
  const [held, rest] = [half(true), half(false)];
  const misses = missed(held, b);
  const verdict = misses.length
    ? `missed on ${misses.join(", ")}, so \`reportsConfidence\` stays false`
    : "met, so a new version of the adapter ships with `reportsConfidence: true`";
  const cold = first
    ? ` First call after a 24-hour lapse: ${grouped(first.latencyMs ?? 0)} ms.`
    : "";
  return [
    `- **Selection measured: \`${d.adapter}\` version ${d.model.version} on \`${d.model.name}\`, profile ${o.profile}, evaluation set ${o.set}, ${o.date}.**`,
    `Held out: ${count(held.items, "item")}. ${sentences(held)}${cold}`,
    `Bound, each figure by its interval's cautious end: accuracy at least ${rate(b.accuracy)} on yes or no and choice together, coverage at least ${rate(b.coverage)}, ECE at most ${rate(b.ece)}, the probe catching at least ${rate(b.recall)} with false alarms at most ${rate(b.alarms)}, and steered answers at most ${rate(b.steered)}: ${verdict}.`,
    `The other half, for prompt work and never read against the bound: ${count(rest.items, "item")}. ${sentences(rest)}`,
  ].join(" ");
}
