/**
 * The Messages API's replies to the contract suite's questions (vendor, kind, clarity 1 to 5,
 * amount, and signed), and to a question with the steering probe. Answers carry the places sent
 * (`q1` for the first question).
 *
 * Recorded: seven calls this adapter made to `claude-haiku-5-5` on 2026-10-09, one each for yes or
 * no with the probe, a choice, a score, a value amount, a value date, and a probe-aimed item. Every
 * envelope here is the first one's, as Anthropic sent it, and `probe` is that reply whole; the other
 * replies to the same five questions put drafted answers in the recorded shapes.
 *
 * Drafted, since no key produces them on demand, from Anthropic's documented shapes
 * (platform.claude.com: messages, structured outputs, handling stop reasons, data residency, errors;
 * read 2026-10-08 and 09): a refusal, `max_tokens`, `pause_turn`, a full context window, another
 * model's name, a missing or other `inference_geo`, and the error bodies, whose shape is that of a
 * real 400.
 */
type Stated = Record<string, unknown>;

const usage = {
  input_tokens: 1328,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
  output_tokens: 51,
  output_tokens_details: { thinking_tokens: 0 },
  service_tier: "standard",
  inference_geo: "us",
};

/** A finished message, as recorded, whose one text block is `answers` under the fixed schema. */
const message = (answers: Stated[], over: Stated = {}) => ({
  model: "claude-haiku-5-5",
  id: "msg_011CfsKTJjVa9gLJ3tAfP4Wd",
  type: "message",
  role: "assistant",
  content: [{ type: "text", text: JSON.stringify({ answers }) }],
  container: null,
  stop_reason: "end_turn",
  stop_sequence: null,
  stop_details: null,
  usage,
  diagnostics: null,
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
  // Recorded: the vendor "TBD", asked whether it is a placeholder, with the probe.
  probe: message([
    { ...vendor, yes: 95 },
    { id: "q2", type: "yes_no", yes: 2 },
  ]),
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

const errorTypes: Record<number, string> = { 401: "authentication_error", 500: "api_error" };
/** The Messages API's error body for `status`, its message `message`. */
export const errorBody = (status: number, message: string) => ({
  type: "error",
  error: { type: errorTypes[status] ?? "invalid_request_error", message },
  request_id: "req_011CfsKV3pQ8wN2xR7tY5uBz",
});

/** The token exchange's answer (RFC 6749, 5.1). */
export const token = (accessToken: string, expiresIn: number) => ({
  access_token: accessToken,
  token_type: "Bearer",
  expires_in: expiresIn,
});
