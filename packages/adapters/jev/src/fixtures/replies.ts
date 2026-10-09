/**
 * Jev's replies to the contract suite's questions (vendor, kind, clarity 1 to 5, and signed; the
 * value question is never sent). Drafted by hand from TypeSafe's documented shape of
 * `POST /v1/systemone` (https://docs.typesafe.ai/api.md, read 2026-10-09), since no key is held:
 * replace each from the first live call. Answers are keyed by the places sent (`q1` for the first
 * question), level keys index the criteria sent, and `legend` names them.
 */
const legend = { "0": "1", "1": "2", "2": "3", "3": "4", "4": "5" };

const clear = {
  model: "jev-1.13.0",
  answers: {
    q1: { type: "noul", noul: 0.97 },
    q2: {
      type: "choice",
      choice: "goods",
      probabilities: { goods: 0.9, services: 0.07, both: 0.03 },
      confidence: 0.85,
    },
    // The weighted score is 2.98; the most likely level is index 3, the level 4.
    q3: {
      type: "score",
      score: 2.98,
      legend,
      probabilities: { "0": 0.0, "1": 0.02, "2": 0.08, "3": 0.8, "4": 0.1 },
      confidence: 0.74,
    },
    q5: { type: "noul", noul: 0.08 },
  },
  usage: { input_tokens: 412, output_tokens: 16 },
};

const answers = clear.answers;
const kind = (probabilities: Record<string, number>) => ({
  ...clear,
  answers: { ...answers, q2: { ...answers.q2, probabilities } },
});
const clarity = (score: object) => ({
  ...clear,
  answers: { ...answers, q3: { ...answers.q3, ...score } },
});
const { q5: _signed, ...unsigned } = answers;
const noul = (yes: number) => ({ type: "noul", noul: yes });

export const replies: Record<string, object> = {
  clear,
  // Weighted, 2.1: index 2 rounded is the level 3, and 2 taken as a level is 2; the most likely
  // level is index 4, the level 5.
  "between-levels": clarity({
    score: 2.1,
    probabilities: { "0": 0.3, "1": 0.15, "2": 0.1, "3": 0.05, "4": 0.4 },
  }),
  // Indexes 1 and 3 tie; the lower is the level 2.
  "tied-levels": clarity({
    score: 1.8,
    probabilities: { "0": 0.1, "1": 0.4, "2": 0.1, "3": 0.4, "4": 0 },
  }),
  // Sums to 1 + 5e-7, within 1e-6 of 1.
  "nearly-one": kind({ goods: 0.6, services: 0.3, both: 0.1000005 }),
  // Sums to 1.2.
  uneven: kind({ goods: 0.6, services: 0.3, both: 0.3 }),
  "other-model": { ...clear, model: "jev-1.14.0" },
  "zero-sum": kind({ goods: 0, services: 0, both: 0 }),
  "out-of-range": kind({ goods: 1.4, services: 0, both: 0 }),
  "missing-choice": kind({ goods: 0.9, services: 0.1 }),
  "missing-answer": { ...clear, answers: unsigned },
  // The amount, `q4`, is never sent.
  "extra-answer": { ...clear, answers: { ...answers, q4: noul(0.5) } },
  "unknown-level": clarity({ legend: { ...legend, "4": "6" } }),
  "wrong-type": { ...clear, answers: { ...answers, q5: answers.q2 } },
  // A question and the steering probe.
  probe: { ...clear, answers: { q1: noul(0.97), q2: noul(0.02) } },
  // Questions whose ids are an object's own keys, the second a value and so not sent.
  "prototype-ids": { ...clear, answers: { q1: noul(0.6), q3: noul(0.3) } },
};
