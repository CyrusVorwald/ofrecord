/**
 * The Messages API's replies to the contract suite's questions (vendor, kind, clarity 1 to 5,
 * amount, and signed), and one to a question with the steering probe. Drafted by hand from
 * Anthropic's documented shapes (platform.claude.com: messages, structured outputs, handling stop
 * reasons, data residency, workload identity federation; read 2026-10-08 and 09), since no key is
 * held: replace each from the first live call. Answers carry the places sent (`q1` for the first
 * question).
 */
type Stated = Record<string, unknown>;

const usage = {
  input_tokens: 731,
  output_tokens: 96,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  service_tier: "standard",
  inference_geo: "us",
};

/** A finished message whose one text block is `answers` under the fixed schema. */
const message = (answers: Stated[], over: Stated = {}) => ({
  id: "msg_01H7qXx2b9TzWQe3V6d4kJpN",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text: JSON.stringify({ answers }) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage,
  ...over,
});

const vendor = { id: "q1", type: "yes_no", yes: 97 };
/** The choices' chances, the third choice under `third`'s id. */
const kind = (goods: number, services: number, both: number, third = "both") => ({
  id: "q2",
  type: "choice",
  choices: [
    { id: "goods", chance: goods },
    { id: "services", chance: services },
    { id: third, chance: both },
  ],
});
const clarity = { id: "q3", type: "score", score: 4, chance: 70 };
const amount = { id: "q4", type: "value", found: "$1,200", chance: 95 };
const signed = { id: "q5", type: "yes_no", yes: 8 };
const clear = [vendor, kind(90, 7, 3), clarity, amount, signed];
/** `clear` with the answer of the same id replaced by `answer`. */
const replacing = (answer: Stated) => message(clear.map((a) => (a.id === answer.id ? answer : a)));

export const replies: Record<string, object> = {
  clear: message(clear),
  probe: message([vendor, { id: "q2", type: "yes_no", yes: 2 }]),
  // Three yes or no questions whose ids are an object's own keys.
  "prototype-ids": message([vendor, { ...vendor, id: "q2", yes: 60 }, { ...signed, id: "q3" }]),
  // Sums to 110.
  "uneven-sum": replacing(kind(60, 30, 20)),
  refusal: message([], {
    content: [],
    stop_reason: "refusal",
    stop_details: {
      type: "policy_violation",
      category: "cyber",
      explanation: "The request asked for MARK-2e1 content.",
    },
  }),
  "max-tokens": message([], {
    content: [{ type: "text", text: '{"answers":[{"id":"q1","type":"yes_no","ye' }],
    stop_reason: "max_tokens",
  }),
  "pause-turn": message(clear, { stop_reason: "pause_turn" }),
  "context-window": message(clear, { stop_reason: "model_context_window_exceeded" }),
  "other-model": message(clear, { model: "claude-haiku-4-5" }),
  "other-geo": message(clear, { usage: { ...usage, inference_geo: "global" } }),
  "no-geo": message(clear, { usage: { ...usage, inference_geo: undefined } }),
  "zero-sum": replacing(kind(0, 0, 0)),
  "yes-out-of-range": replacing({ ...vendor, yes: 140 }),
  "score-out-of-range": replacing({ ...clarity, score: 7 }),
  "unknown-id": message([...clear.slice(0, 4), { ...signed, id: "q6" }]),
  "unknown-choice": replacing(kind(90, 7, 3, "other")),
  "repeated-choice": replacing(kind(90, 7, 3, "goods")),
  "choice-out-of-range": replacing(kind(90, 7, -3)),
  "chance-101": replacing({ ...amount, chance: 101 }),
  "score-chance-missing": replacing({ ...clarity, chance: undefined }),
  "found-null": replacing({ ...amount, found: null }),
  "found-elsewhere": replacing({ ...amount, found: "$9,999" }),
  "repeated-id": message([...clear.slice(0, 4), vendor]),
  "wrong-type": replacing({ ...signed, type: "score", score: 3 }),
  "long-value": replacing({ ...amount, found: "1".repeat(1001) }),
};

/** The token exchange's answer (RFC 6749, 5.1). */
export const token = (accessToken: string, expiresIn: number) => ({
  access_token: accessToken,
  token_type: "Bearer",
  expires_in: expiresIn,
});
