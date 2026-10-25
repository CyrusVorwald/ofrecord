import { recordProblems } from "./model.ts";
import { count, type ModelName } from "./records.ts";

/**
 * The model port's text completion (ADR 0009, section 2): fixed system text, a conversation, and
 * the tools the caller offers in; text, the tool calls it asks for, and its citations out. It serves
 * the assistant, Enhanced notes, and later the Agents OfRecord runs. A citation names sources by the
 * ids the caller handed over in tool results, as character spans of the answer's text; the port
 * never resolves a citation by its text, and checking each id is the service's (ADR 0013, section 8).
 */
export interface TextCompletionPort {
  /**
   * One round of the conversation. Throws `timeout`, `provider_error`, or `rate_limited` for a
   * failure worth trying again; `access_revoked` or `invalid_request` for a refusal by its status
   * that would repeat (`codeOfStatus`); `refused` for the provider's refusal, which would repeat;
   * and `invalid_input` for input outside the port's limits, before anything is sent. Keeps nothing.
   */
  complete(input: CompletionInput, options?: CompletionOptions): Promise<CompletionOutput>;
  /** Which adapter, model, and version answer; read once at startup. */
  describe(): CompletionDescription;
}

/**
 * How a caller follows a round as it is written: `onText` hears each piece of the answer's text in
 * order, which joined are the output's `text`; `signal` ends the round early, refused as `timeout`.
 * The output, with its citations and tool calls, is still the one answer the caller checks.
 */
interface CompletionOptions {
  onText?: (delta: string) => void;
  signal?: AbortSignal;
}

/**
 * A passage a citation may name: a row the caller read, by its id and version, with its text.
 * Text written outside the Organization says so, with its author, and stays a source of its own,
 * never mixed into another's text (ADR 0013, section 8).
 */
export interface CompletionSource {
  /** The caller's id for it, such as `evidence:<id>@3`; at most 200 characters. */
  id: string;
  title: string;
  text: string;
  outside?: { author: string };
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** What a tool call answered: a short summary for the model and the sources it may cite. */
export interface ToolResult {
  callId: string;
  summary: string;
  sources: CompletionSource[];
  isError?: boolean;
}

export type CompletionMessage =
  | { role: "person"; text: string }
  | {
      role: "assistant";
      text: string;
      toolCalls: ToolCall[];
      /** The round's `opaque`, sent back unchanged within the same turn; never stored or shown. */
      opaque?: unknown;
    }
  | { role: "tool"; results: ToolResult[] };

export interface ToolSpec {
  /** A registry operation's name. */
  name: string;
  description: string;
  /** JSON Schema of an object. */
  inputSchema: Record<string, unknown>;
}

export interface CompletionInput {
  /** Fixed text, versioned with its caller; never a person's or an outside text. */
  system: string;
  /** Starts with the person; tool results answer the assistant message before them. */
  messages: CompletionMessage[];
  tools: ToolSpec[];
  /**
   * `none` keeps the tools offered but lets the round call none of them, so it answers in text from
   * what the conversation holds: a caller's last round. `auto`, the default, lets it choose.
   */
  toolChoice?: "auto" | "none";
  maxTokens: number;
  timeoutMs: number;
}

/** A character span of the answer's text and the sources it rests on, by id. */
export interface Citation {
  start: number;
  end: number;
  sourceIds: string[];
}

export interface CompletionOutput {
  text: string;
  citations: Citation[];
  toolCalls: ToolCall[];
  /** `tool_use` when it asks for tool calls; `max_tokens` when it was cut off. */
  stop: "end" | "tool_use" | "max_tokens";
  model: ModelName;
  /**
   * As the provider bills: `inputUnits` the whole input, and `cachedInputUnits` the part of it read
   * from the provider's prompt cache.
   */
  usage: { inputUnits: number; outputUnits: number; cachedInputUnits?: number };
  latencyMs: number;
  /**
   * The provider's own record of the round (its thinking among it), which the next round of the
   * same turn sends back unchanged; never stored, never shown.
   */
  opaque?: unknown;
}

export interface CompletionDescription {
  adapter: string;
  model: ModelName;
  /** The most characters of system text, messages, and sources it accepts in one call. */
  maxInputCharacters: number;
}

/** Every source the conversation handed the model, by id. */
const sourcesOf = (messages: CompletionMessage[]): Map<string, CompletionSource> =>
  new Map(
    messages.flatMap((m) =>
      m.role === "tool" ? m.results.flatMap((r) => r.sources.map((s) => [s.id, s] as const)) : [],
    ),
  );

/** How many characters a call carries, as `maxInputCharacters` counts them. */
export const inputCharacters = (input: CompletionInput): number =>
  input.system.length +
  input.messages.reduce(
    (total, m) =>
      total +
      (m.role === "tool"
        ? m.results.reduce(
            (sum, r) => sum + r.summary.length + r.sources.reduce((n, s) => n + s.text.length, 0),
            0,
          )
        : m.text.length),
    0,
  );

/** The ids of the tool calls the assistant message before each tool message asked for. */
function unansweredCalls(messages: CompletionMessage[]): string[] {
  const out: string[] = [];
  messages.forEach((m, i) => {
    if (m.role !== "tool") return;
    const before = messages[i - 1];
    const asked = before?.role === "assistant" ? before.toolCalls.map((c) => c.id) : [];
    for (const r of m.results) if (!asked.includes(r.callId)) out.push(r.callId);
  });
  return out;
}

/** Why `input` is outside the port's limits; empty when it is within them. */
export function completionInputProblems(input: CompletionInput, maxCharacters: number): string[] {
  const out: string[] = [];
  if (input.messages[0]?.role !== "person") out.push("The conversation starts with the person.");
  for (const id of unansweredCalls(input.messages))
    out.push(`Tool result ${id} answers no tool call.`);
  const ids = [...sourcesOf(input.messages).keys()];
  if (ids.some((id) => !id || id.length > 200)) out.push("A source id is 1 to 200 characters.");
  if (!(count(input.maxTokens) && input.maxTokens > 0))
    out.push("maxTokens is a count above zero.");
  if (!(Number.isFinite(input.timeoutMs) && input.timeoutMs > 0))
    out.push("The time limit must be a number above zero.");
  if (inputCharacters(input) > maxCharacters)
    out.push(`The call carries more than ${maxCharacters} characters.`);
  return out;
}

/** How the citations break the contract: spans inside the text, each naming sources it was given. */
function citationProblems(input: CompletionInput, output: CompletionOutput): string[] {
  const known = sourcesOf(input.messages);
  return output.citations.flatMap((c) => [
    ...(count(c.start) && c.end > c.start && c.end <= output.text.length
      ? []
      : [`A citation's span ${c.start} to ${c.end} is not inside the text.`]),
    ...(c.sourceIds.length === 0 ? ["A citation names no source."] : []),
    ...c.sourceIds
      .filter((id) => !known.has(id))
      .map((id) => `A citation names ${id}, which no tool result gave.`),
  ]);
}

/**
 * How the tool calls break the contract: each offered, each id once, none when the caller chose
 * none, with the stop that says so.
 */
function toolCallProblems(input: CompletionInput, output: CompletionOutput): string[] {
  const offered = new Set(input.tools.map((t) => t.name));
  const ids = output.toolCalls.map((c) => c.id);
  return [
    ...(new Set(ids).size === ids.length ? [] : ["A tool call id repeats."]),
    ...(input.toolChoice === "none" && ids.length
      ? ["A tool call came when the caller chose none."]
      : []),
    ...output.toolCalls
      .filter((c) => !offered.has(c.name))
      .map((c) => `The tool ${c.name} was not offered.`),
    ...((output.stop === "tool_use") === output.toolCalls.length > 0
      ? []
      : ["Tool calls come with the stop `tool_use`, and only then."]),
  ];
}

/** How `output` breaks the contract for `input`; empty when it keeps it. */
export function completionOutputProblems(
  input: CompletionInput,
  output: CompletionOutput,
): string[] {
  return [
    ...citationProblems(input, output),
    ...toolCallProblems(input, output),
    ...recordProblems(output),
  ];
}
