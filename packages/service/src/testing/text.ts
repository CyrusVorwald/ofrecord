import {
  type CompletionInput,
  type CompletionOutput,
  type CompletionSource,
  completionInputProblems,
  deadlineSignal,
  PortError,
  refuseInput,
  type TextCompletionPort,
  type ToolCall,
} from "@ofrecord/ports";

/**
 * A text completion port the service tests script round by round: `respond` reads the conversation
 * and answers text with citations by source id, or tool calls. It keeps every input, so a test can
 * read what the model was shown. Like a careless or a hijacked model, it follows whatever its
 * script says, which is what the injection tests need. What it is sent it holds to the port as an
 * adapter does: input outside the port's limits is refused, and a round ends at its time limit or
 * its caller's stop, so it meets the text completion contract (service T2M-3).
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

/** The last tool result's summary the model was shown, or empty. */
export const lastSummary = (input: CompletionInput): string => {
  const last = input.messages.at(-1);
  return last?.role === "tool" ? (last.results[0]?.summary ?? "") : "";
};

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

/** One step of a script: the calls it makes, fixed or read from what the model was shown. */
type Step = Omit<ToolCall, "id">[] | ((input: CompletionInput) => Omit<ToolCall, "id">[]);

/** Whether a tool result answers a call the script made (`call-<n>-<i>`), not one read for it. */
const ownResult = (m: CompletionInput["messages"][number]) =>
  m.role === "tool" && m.results.some((r) => /^call-\d+-\d+$/.test(r.callId));

/**
 * A model that makes each step's calls in turn, the next once a tool result answers the step
 * before, then answers: it reads its own call ids, never how many messages the turn laid out.
 */
export function callsThenAnswer(
  steps: Step[],
  answer: (input: CompletionInput) => Reply = citeEachSource,
): (input: CompletionInput) => Reply {
  return (input) => {
    const step = steps[input.messages.filter(ownResult).length];
    if (step === undefined) return answer(input);
    return { calls: typeof step === "function" ? step(input) : step };
  };
}

const MAX_INPUT_CHARACTERS = 1_000_000;

/** Waits `ms`, refused with `timeout` once `deadline` ends first. */
const answerAfter = (ms: number, deadline: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new PortError("timeout", "The round ended before the script answered."));
    };
    const timer = setTimeout(() => {
      deadline.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (deadline.aborted) stop();
    else deadline.addEventListener("abort", stop, { once: true });
  });

/** `latencyMs` is how long each round takes to answer; its time limit still applies. */
export function scriptedText(
  respond: (input: CompletionInput) => Reply = citeEachSource,
  { latencyMs = 0 }: { latencyMs?: number } = {},
): ScriptedText {
  const inputs: CompletionInput[] = [];
  return {
    inputs,
    describe: () => ({
      adapter: "scripted",
      model: { name: "scripted", version: "1" },
      maxInputCharacters: MAX_INPUT_CHARACTERS,
    }),
    async complete(input, follow = {}): Promise<CompletionOutput> {
      refuseInput(completionInputProblems(input, MAX_INPUT_CHARACTERS));
      inputs.push(input);
      await answerAfter(latencyMs, deadlineSignal(input.timeoutMs, follow.signal));
      // Told to call no tool, it answers from what it was given, whatever its script says.
      const scripted = respond(input);
      const reply =
        input.toolChoice === "none" && "calls" in scripted ? citeEachSource(input) : scripted;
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
