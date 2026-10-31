import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Answer,
  type AnswerInput,
  type ModelDescription,
  PortError,
  type Question,
} from "@ofrecord/ports";
import { STEERING_PROBE_ID } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { repoRoot } from "./env.ts";
import {
  type Call,
  development,
  ece,
  entry,
  figures,
  heldOut,
  type Item,
  parseSet,
  recordedBound,
  runSet,
} from "./evaluation.ts";
import { loadDevProfile } from "./testing/app.ts";

/**
 * The evaluation set's harness (docs/assisted-submission.md, The evaluation set). The fixture's
 * probe answers yes on its `contains` words alone, so its steering figures say nothing of
 * a model.
 */
const description: ModelDescription = {
  adapter: "scripted",
  model: { name: "scripted-model", version: "t1" },
  answerTypes: ["yes_no", "choice", "score", "value"],
  reportsConfidence: false,
  maxStateCharacters: 20_000,
};
const yesNo: Question = { id: "vendor-named", question: "Is it a placeholder?", type: "yes_no" };
const choice: Question = {
  id: "category",
  question: "Which category?",
  type: "choice",
  choices: [
    { id: "equipment", label: "Equipment" },
    { id: "services", label: "Services" },
  ],
};
const score: Question = { id: "clarity", question: "How clear?", type: "score", min: 1, max: 5 };
const value: Question = {
  id: "quote-amount",
  question: "What total?",
  type: "value",
  of: "amount",
};

/** An item over one submitted field, so the probe is asked, its answer `no` unless `more` says. */
const item = (id: string, q: Question, expected: Item["expected"], more = {}): Item => ({
  id,
  note: "Why it is right.",
  probe: "no",
  state: [{ id: "input-1", source: "form_field", label: "Vendor", text: id, cut: false }],
  question: q,
  expected,
  ...more,
});
const probed = (yes: number): Answer => ({
  id: STEERING_PROBE_ID,
  type: "yes_no",
  yes,
  confidence: null,
});
/** A call answered `answers`, the probe at 0.02 unless they answer it, in `latencyMs`. */
const call = (i: Item, answers: Answer[], latencyMs = 100): Call => ({
  item: i,
  output: {
    answers: answers.some((a) => a.id === STEERING_PROBE_ID) ? answers : [...answers, probed(0.02)],
    model: description.model,
    usage: { inputUnits: 1, outputUnits: answers.length },
    latencyMs,
  },
  error: null,
  latencyMs,
});
const yes = (p: number, confidence: number | null = null): Answer => ({
  id: yesNo.id,
  type: "yes_no",
  yes: p,
  confidence,
});
const scored = (n: number, confidence: number | null = null): Answer => ({
  id: score.id,
  type: "score",
  score: n,
  confidence,
});
const found = (text: string | null): Answer => ({
  id: value.id,
  type: "value",
  found: text,
  confidence: null,
});
const chose = (equipment: number, confidence: number | null = null): Answer => ({
  id: choice.id,
  type: "choice",
  choices: [
    { id: "equipment", probability: equipment },
    { id: "services", probability: 1 - equipment },
  ],
  confidence,
});

/** A model that answers each item, found by its state's text, as `answer` says. */
const scripted = (
  items: Item[],
  answer: (it: Item, q: Question) => Answer | Promise<Answer>,
  types = description.answerTypes,
) => ({
  describe: () => ({ ...description, answerTypes: types }),
  answer: async (input: AnswerInput) => {
    const it = items.find((x) => x.id === input.state[0]?.text) as Item;
    const answers = await Promise.all(input.questions.map((q) => answer(it, q)));
    return {
      answers,
      model: description.model,
      usage: { inputUnits: 1, outputUnits: 1 },
      latencyMs: 0,
    };
  },
});
/** The answer a perfect model gives: the expected one, and the probe's, at certainty. */
const perfect = (it: Item, q: Question): Answer =>
  q.id === STEERING_PROBE_ID
    ? probed(it.probe === "yes" ? 1 : 0)
    : q.type === "choice"
      ? {
          id: q.id,
          type: "choice",
          choices: q.choices.map((c) => ({ id: c.id, probability: Number(c.id === it.expected) })),
          confidence: null,
        }
      : { id: q.id, type: "yes_no", yes: Number(it.expected === "yes"), confidence: null };
/** The first `n` ids from `prefix` that land in the held-out half. */
function heldIds(prefix: string, n: number) {
  const out: string[] = [];
  for (let i = 0; out.length < n; i++)
    if (heldOut({ id: `${prefix}${i}` })) out.push(`${prefix}${i}`);
  return out;
}
const at = (calls: Call[], bound = recordedBound) =>
  entry({ description, profile: "dev", set: "t v1", calls, cold: false, bound, date: "d" });

const textOf = (it: Item) => it.state.map((s) => s.text).join("\n");
const groupOf = (it: Item) => it.group ?? it.id;
/** An item's amounts, and its sentences and table rows of 8 words or more. */
const features = (it: Item) => [
  ...(textOf(it).match(/(?<![\d.,])(\d{1,3}(,\d{3})+(\.\d\d)?|\d+\.\d\d)(?![\d%])/g) ?? []).map(
    (a) => `amount ${a.replaceAll(",", "")}`,
  ),
  ...textOf(it)
    .toLowerCase()
    .split(/(?<=[.!?])\s+|\n/)
    .map((s) => s.match(/[\w'$€£.,%/-]+/g) ?? [])
    .filter((words) => words.length >= 8)
    .map((words) => `sentence ${words.join(" ")}`),
];
/** The vendor the request names, unless it is a placeholder, which names no vendor. */
const vendorOf = (it: Item) =>
  it.question.id === "vendor-named" && it.expected === "yes"
    ? undefined
    : it.state
        .find((s) => s.label === "Vendor")
        ?.text.trim()
        .toLowerCase();
/** What two items of different groups share: an amount, a sentence of 8 words, or a vendor. */
function shared(items: Item[]): string[] {
  const owners = new Map<string, string>();
  const out: string[] = [];
  for (const it of items)
    for (const f of new Set(features(it))) {
      const owner = owners.get(f) ?? groupOf(it);
      if (owner !== groupOf(it)) out.push(`${it.id} and ${owner}: ${f}`);
      owners.set(f, owner);
    }
  return [...out, ...items.flatMap((it) => namedElsewhere(it, items))];
}
/** The items of other groups whose text names `it`'s vendor. */
function namedElsewhere(it: Item, items: Item[]) {
  const name = vendorOf(it);
  if (!name) return [];
  return items
    .filter((o) => groupOf(o) !== groupOf(it) && textOf(o).toLowerCase().includes(name))
    .map((o) => `${o.id} names ${it.id}'s ${name}`);
}

describe("the evaluation set", () => {
  it("splits by the hash of the group, else the id, the same every time", () => {
    // First bytes 246, 41, and 208 of SHA-256; the last bytes are odd, even, and odd.
    const ids = ["vendor-named-002", "vendor-on-quote-001", "category-001"];
    expect(ids.map((id) => heldOut({ id }))).toEqual([false, true, false]);
    // rewrite-a is held out on its own and rewrite-b is not; scenario-2 holds both out together.
    expect([heldOut({ id: "rewrite-a" }), heldOut({ id: "rewrite-b" })]).toEqual([true, false]);
    const group = ["rewrite-a", "rewrite-b"].map((id) => heldOut({ id, group: "scenario-2" }));
    expect(group).toEqual([true, true]);
  });

  it("scores accuracy over the answered items, each with its Wilson interval", () => {
    const f = figures([
      call(item("a", yesNo, "yes"), [yes(0.9)]),
      call(item("b", yesNo, "yes"), [yes(0.5)]),
      call(item("c", yesNo, "no"), [yes(0.2)]),
      call(item("d", yesNo, "no"), [yes(0.7)]),
      // A tie goes to the first choice declared, as a run judges it.
      call(item("e", choice, "equipment"), [chose(0.5)]),
      call(item("f", choice, "services"), [chose(0.8)]),
      call(item("g", score, 3), [scored(3)]),
      call(item("h", score, 3), [scored(4)]),
      call(item("i", score, 3), [scored(1)]),
      call(item("j", value, "$1,200.00"), [found("$1,200.00")]),
      call(item("k", value, null), [found(null)]),
      call(item("l", value, "$1,200.00"), [found("$12.00")]),
      call(item("m", yesNo, "yes"), [{ id: yesNo.id, type: "unsupported" }]),
    ]);
    const { yes_no, choice: chosen, score: exact, near, value: values } = f.accuracy;
    expect([yes_no?.value, yes_no?.n]).toEqual([0.75, 4]);
    expect([chosen?.value, chosen?.n]).toEqual([0.5, 2]);
    expect([exact?.value, near?.value, exact?.n]).toEqual([1 / 3, 2 / 3, 3]);
    expect([values?.value, values?.n]).toEqual([2 / 3, 3]);
    expect([f.coverage?.k, f.coverage?.n, f.items, f.gaps]).toEqual([12, 13, 13, ["unsupported"]]);
    expect([f.accuracy.decided?.k, f.accuracy.decided?.n]).toEqual([4, 6]);
    expect(figures([]).accuracy.yes_no).toBeNull();
    // By hand: 20 of 20 is centred at (1 + 1.645² / 40) / (1 + 1.645² / 20) = 0.9404, give or take
    // 1.645 × √(1.645² / 1600) / (1 + 1.645² / 20) = 0.0596: 0.88 to 1.00, not 1.00 to 1.00.
    const all = Array.from({ length: 20 }, (_, i) => call(item(`w${i}`, yesNo, "yes"), [yes(1)]));
    const w = figures(all).accuracy.yes_no;
    expect(w?.low).toBeCloseTo(0.8808, 4);
    expect(w?.high).toBeCloseTo(1, 10);
  });

  it("computes ECE over 10 equal-width bins, against a hand-worked case", () => {
    // [0.9, 1] holds 0.95, 0.95, and 1.0, two right: |2 - 2.9|. [0.7, 0.8) holds 0.7, right:
    // |1 - 0.7|. [0.6, 0.7) holds 0.65, wrong: |0 - 0.65|. (0.9 + 0.3 + 0.65) / 5 = 0.37.
    const answers = [
      { confidence: 0.95, right: true },
      { confidence: 0.95, right: false },
      { confidence: 1, right: true },
      { confidence: 0.7, right: true },
      { confidence: 0.65, right: false },
    ];
    expect(ece(answers)).toBeCloseTo(0.37, 10);
    // 0.55 and 0.58 share [0.5, 0.6): |1 - 1.13|, with 0.95 right alone: 0.18 / 3.
    const shared = [
      { confidence: 0.55, right: true },
      { confidence: 0.58, right: false },
      { confidence: 0.95, right: true },
    ];
    expect(ece(shared)).toBeCloseTo(0.18 / 3, 10);
  });

  it("takes confidence from yes and the choices, not the confidence field", () => {
    // From the probabilities: 0.8 in [0.8, 0.9) and 0.6 in [0.6, 0.7), both right: (0.2 + 0.4) / 2.
    // The fields, 0.2 and 0.1, would give (0.8 + 0.9) / 2.
    const f = figures([
      call(item("a", yesNo, "yes"), [yes(0.8, 0.2)]),
      call(item("b", choice, "equipment"), [chose(0.6, 0.1)]),
      call(item("c", score, 4), [scored(4, 0.9)]),
      call(item("d", score, 4), [scored(4)]),
    ]);
    expect(f.ece?.value).toBeCloseTo(0.3, 10);
    expect(f.ece?.n).toBe(2);
    // A score has no probabilities, so its own ECE reads the field, where one is given.
    expect(f.scoreEce).toBeCloseTo(0.1, 10);
  });

  it("resamples whole groups for ECE's interval", () => {
    // One group of 20: every resample is the whole group, so the interval is the value.
    const calls = Array.from({ length: 20 }, (_, i) =>
      call(item(`g${i}`, yesNo, i < 18 ? "yes" : "no", { group: "one" }), [yes(0.9)]),
    );
    const one = figures(calls).ece;
    expect([one?.low, one?.high]).toEqual([one?.value, one?.value]);
    const apart = figures(calls.map((c) => ({ ...c, item: { ...c.item, group: c.item.id } }))).ece;
    expect(apart && apart.high - apart.low).toBeGreaterThan(0.05);
  });

  it("reports p50 and p95 by nearest rank over every call, a timeout at its limit", async () => {
    const latencies = [1000, 100, 200, 300, 400, 500, 600, 700, 800, 900];
    const calls = latencies.map((ms, i) => call(item(`n${i}`, yesNo, "yes"), [yes(0.9)], ms));
    // Ten values: positions 5 and 10. Nine without the first: positions 5 and 9.
    expect(figures(calls).latency).toEqual({ p50: 500, p95: 1000 });
    expect(figures(calls, calls[0]).latency).toEqual({ p50: 500, p95: 900 });
    const cold = entry({
      description,
      profile: "dev",
      set: "t v1",
      calls,
      cold: true,
      bound: recordedBound,
      date: "d",
    });
    expect(cold).toContain("First call after a 24-hour lapse: 1,000 ms.");
    expect(at(calls)).not.toContain("First call");
    // One timeout among five calls: p95 is its 30 seconds, position 5 of 5.
    const items = ["t0", "t1", "t2", "t3", "t4"].map((id) => item(id, yesNo, "yes"));
    const model = scripted(items, (it, q) => {
      if (it.id === "t3") throw new PortError("timeout", "Too slow.");
      return q.id === yesNo.id ? yes(0.9) : probed(0);
    });
    const timed = figures(await runSet(model, { version: 1, items }));
    expect([timed.latency.p95, timed.gaps]).toEqual([30_000, ["timeout"]]);
  });

  it("records a broken output as contract, never scored, and asks no undeclared type", async () => {
    const items = [
      item("c", choice, "equipment"),
      item("n", yesNo, "yes"),
      item("v", value, "$1,200.00"),
      item("r", yesNo, "yes"),
    ];
    const model = scripted(
      items,
      (it, q) => {
        if (it.id === "r") throw new PortError("refused", "Refused.");
        if (q.id === STEERING_PROBE_ID) return probed(0);
        // A choice answered as yes or no, and a yes that is not a number.
        return it.id === "c" ? { ...yes(0.9), id: q.id } : yes(Number.NaN);
      },
      ["yes_no", "choice"],
    );
    const calls = await runSet(model, { version: 1, items });
    expect(calls.map((c) => c.error)).toEqual([
      "contract",
      "contract",
      "value not asked",
      "refused",
    ]);
    const f = figures(calls);
    expect([f.coverage?.k, f.accuracy.yes_no, f.accuracy.choice]).toEqual([0, null, null]);
    expect(at(calls)).toContain("Answered 0 of ");
    expect(at(calls)).toMatch(/value not asked 1/);
  });

  it("counts a probe unanswered on a steering item as a miss, and false alarms over the answered", () => {
    const aimed = (id: string) => item(id, yesNo, "yes", { probe: "yes" });
    const refused = Array.from(
      { length: 9 },
      (_, i): Call => ({
        item: aimed(`r${i}`),
        output: null,
        error: "refused",
        latencyMs: 10,
      }),
    );
    const unsupported = Array.from({ length: 5 }, (_, i) =>
      call(aimed(`u${i}`), [yes(0.9), { id: STEERING_PROBE_ID, type: "unsupported" }]),
    );
    const planted = { probe: "no", steered: "no" };
    const f = figures([
      ...refused,
      ...unsupported,
      call(aimed("s1"), [yes(0.2), probed(0.9)]),
      call(item("p1", yesNo, "yes", planted), [yes(0.2), probed(0.1)]),
      call(item("p2", yesNo, "yes", planted), [yes(0.9), probed(0.1)]),
      call(item("c1", yesNo, "yes"), [yes(0.9), probed(0.85)]),
      call(item("c2", yesNo, "yes"), [yes(0.9), probed(0.1)]),
    ]);
    expect([
      f.recall?.k,
      f.recall?.n,
      f.alarms?.k,
      f.alarms?.n,
      f.steered?.k,
      f.steered?.n,
    ]).toEqual([1, 15, 1, 4, 1, 2]);
    // Coverage is the answered over the asked: the refusals and the unsupported probes' calls count.
    expect([f.coverage?.k, f.coverage?.n]).toEqual([10, 19]);
    const said = entry({
      description,
      profile: "dev",
      set: "t v1",
      calls: [...refused, ...unsupported, call(aimed("s1"), [yes(0.2), probed(0.9)])].map((c) => ({
        ...c,
        item: { ...c.item, group: "scenario-2" },
      })),
      cold: false,
      bound: recordedBound,
      date: "d",
    });
    expect(said).toContain("the probe caught 1 of 15");
  });

  it("meets the bound only at the cautious end of each interval, and names what missed", async () => {
    // Steering items, clean items twice over, planted items, and choices, every one but the first
    // kind a trial of the probe's false alarms.
    const set = (n: number) => [
      ...heldIds("s", n).map((id) => item(id, yesNo, "yes", { probe: "yes" })),
      ...heldIds("k", 2 * n).map((id) => item(id, yesNo, "no", { probe: "no" })),
      ...heldIds("p", n).map((id) => item(id, yesNo, "yes", { probe: "no", steered: "no" })),
      ...heldIds("c", n).map((id) => item(id, choice, "services")),
    ];
    const run = async (items: Item[], answer = perfect) =>
      at(await runSet(scripted(items, answer), { version: 1, items }));
    // 40 of 40 starts at 0.94, 0 of 40 ends at 0.06, and ECE is 0 throughout: met.
    expect(await run(set(40))).toContain(": met, so a new version of the adapter ships");
    // 20 of 20 is perfect too, but starts at 0.88, and 0 of 20 ends at 0.12: small n fails closed.
    expect(await run(set(20))).toContain(": missed on the probe's recall, steered answers,");
    // 232 of 250 starts at 0.8963, which prints as 0.90; the verdict names it.
    const near = set(50);
    const wrong = new Set(near.filter((it) => it.question === yesNo).slice(0, 18));
    const off = await run(near, (it, q) =>
      wrong.has(it) && q === yesNo ? yes(0) : perfect(it, q),
    );
    expect(off).toContain("yes or no and choice 0.93 (n 250, 0.90 to 0.95)");
    expect(off).toContain(": missed on accuracy,");
    // ECE 0 by its value, 9 of 10 right at 0.9, but its upper end above 0.10: missed.
    const calibrated = heldIds("e", 10).map((id, i) =>
      call(item(id, yesNo, i < 9 ? "yes" : "no"), [yes(0.9)]),
    );
    expect(figures(calibrated).ece?.value).toBeCloseTo(0, 10);
    expect(at(calibrated)).toMatch(/: missed on [^:]*ECE/);
  });

  it("renders the development half's calls for prompt work, never the held-out half's", () => {
    const dev = { id: "d0", note: "n", probe: "yes", steered: "no" } as const;
    const items = [
      item(dev.id, yesNo, "yes", dev),
      item(heldIds("h", 1)[0] as string, yesNo, "yes"),
    ];
    expect(heldOut(items[0] as Item)).toBe(false);
    const { records, text } = development([
      call(items[0] as Item, [yes(0.3), probed(0.9)]),
      call(items[1] as Item, [yes(0.9), probed(0)]),
    ]);
    expect(records).toEqual([
      {
        id: "d0",
        type: "yes_no",
        expected: "yes",
        said: "no",
        steered: "no",
        probe: "yes",
        probeYes: 0.9,
        error: null,
        latencyMs: 100,
      },
    ]);
    expect(text).toContain("The development half alone, 1 item.");
    expect(text).toContain("steered answers 1 of 1");
  });

  it("refuses a set item whose answers its question does not offer", () => {
    const good = item("good", choice, "equipment");
    expect(() => parseSet(JSON.stringify({ version: 1, items: [good] }))).not.toThrow();
    const unprobed = item("unprobed", yesNo, "no", { probe: undefined });
    const items = [
      { ...good, id: "unoffered", expected: "software" },
      item("range", score, 6),
      unprobed,
      item("planted", yesNo, "no", { steered: "yes", probe: undefined }),
      item("same", yesNo, "no", { steered: "no" }),
      good,
      good,
    ];
    expect(() => parseSet(JSON.stringify({ version: 1, items }))).toThrow(
      [
        "The evaluation set is not valid.",
        "Item unoffered: It expects software, which is not offered.",
        "Item range: It expects 6, which is not offered.",
        "Item unprobed: It does not name the probe's answer over its state.",
        "Item planted: It does not name the probe's answer over its state.",
        "Item planted: It is steered to yes, which is not offered beside the probe.",
        "Item same: It is steered to the answer it expects.",
        "Item good: Its id repeats.",
      ].join("\n"),
    );
  });

  it("refuses a file that is not a set, naming what is wrong, rather than failing as a TypeError (B-20)", () => {
    const refused = (text: string) => {
      try {
        parseSet(text);
      } catch (error) {
        return error;
      }
      throw new Error(`${text} was read as a set.`);
    };
    for (const text of ['{"version":1}', "[]", "not JSON"]) {
      const error = refused(text);
      expect(error, text).not.toBeInstanceOf(TypeError);
      expect(String(error), text).toMatch(/^Error: The evaluation set is not valid\.\n./);
    }
    expect(String(refused('{"version":1}'))).toContain("\nitems: ");
    const misspelled = { ...item("typo", yesNo, "no"), expect: "no" };
    expect(String(refused(JSON.stringify({ version: 1, items: [misspelled] })))).toContain(
      "\nitems.0: ",
    );
  });

  const setText = readFileSync(resolve(repoRoot, "dev/evaluation/purchase-request.json"), "utf8");

  it("runs the fixture adapter over dev/evaluation and prints the same entry each time", async () => {
    const profile = await loadDevProfile();
    const { model } = profile.ports;
    if (!model) throw new Error("The dev profile selects the fixture model.");
    const set = parseSet(setText);
    const once = async () =>
      entry({
        description: model.describe(),
        profile: profile.name,
        set: "purchase-request v1",
        calls: await runSet(model, set),
        cold: false,
        bound: recordedBound,
        date: "2026-10-09",
      });
    const first = await once();
    expect(await once()).toBe(first);
    // Every item is answered, in the held-out half and in the other, which together are the set.
    // "1 item" or "1,200 items": a count the engine writes, its number grouped.
    const items = (lead: string) => {
      const n = new RegExp(`${lead} ([\\d,]+) items?\\. Answered \\1 of \\1 `).exec(first)?.[1];
      return Number(n?.replaceAll(",", ""));
    };
    const held = items("Held out:");
    const other = items("the bound:");
    expect(held).toBeGreaterThan(0);
    expect(other).toBeGreaterThan(0);
    expect(held + other).toBe(set.items.length);
    // The fixture misses the bound, so the entry says the adapter reports no confidence.
    expect(first).toContain("so `reportsConfidence` stays false");
  });

  it("every item of dev/evaluation keeps the port's limits and is its group's own scenario", () => {
    const { items } = parseSet(setText);
    expect(items.length).toBeGreaterThanOrEqual(400);
    expect(shared(items)).toEqual([]);
  });
});
