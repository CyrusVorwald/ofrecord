import {
  type CompletionInput,
  type CompletionOutput,
  type CompletionSource,
  PortError,
  type TextCompletionPort,
  type ToolCall,
} from "@ofrecord/ports";

/**
 * A text completion port the service tests script round by round: `respond` reads the conversation
 * and answers text with citations by source id, or tool calls. It keeps every input, so a test can
 * read what the model was shown. Like a careless or a hijacked model, it follows whatever its
 * script says, which is what the injection tests need.
 */
export interface ScriptedText extends TextCompletionPort {
  inputs: CompletionInput[];
}

export type Reply =
  | { text: string; cite?: { start: number; end: number; sourceIds: string[] }[] }
  | { calls: Omit<ToolCall, "id">[] };

/** Every source the conversation gave, newest first. */
export const sourcesIn = (input: CompletionInput): CompletionSource[] =>
  [...input.messages]
    .reverse()
    .flatMap((m) => (m.role === "tool" ? m.results.flatMap((r) => r.sources) : []));

/** The default reply: one line per source of the newest tool result, each cited. */
export function citeEachSource(input: CompletionInput): Reply {
  const sources = sourcesIn(input).slice(0, 5);
  let text = "";
  const cite = sources.map((s) => {
    const line = `${s.title}.`;
    const start = text.length;
    text += `${line} `;
    return { start, end: start + line.length, sourceIds: [s.id] };
  });
  return { text: text.trim() || "Nothing was read.", cite };
}

export function scriptedText(
  respond: (input: CompletionInput) => Reply = citeEachSource,
): ScriptedText {
  const inputs: CompletionInput[] = [];
  return {
    inputs,
    describe: () => ({
      adapter: "scripted",
      model: { name: "scripted", version: "1" },
      maxInputCharacters: 1_000_000,
    }),
    async complete(input, follow = {}): Promise<CompletionOutput> {
      inputs.push(input);
      if (follow.signal?.aborted) throw new PortError("timeout", "The caller stopped following.");
      const reply = respond(input);
      const base = {
        model: { name: "scripted", version: "1" },
        usage: { inputUnits: 1, outputUnits: 1 },
        latencyMs: 1,
      };
      if ("calls" in reply)
        return {
          ...base,
          text: "",
          citations: [],
          toolCalls: reply.calls.map((c, i) => ({ ...c, id: `call-${inputs.length}-${i}` })),
          stop: "tool_use",
        };
      // The text is told a word at a time, as a provider streams it.
      for (const word of reply.text.match(/\S+\s*|\s+/g) ?? []) follow.onText?.(word);
      return { ...base, text: reply.text, citations: reply.cite ?? [], toolCalls: [], stop: "end" };
    },
  };
}
