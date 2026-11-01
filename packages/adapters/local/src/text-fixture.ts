import { readFile } from "node:fs/promises";
import {
  type Citation,
  type CompletionDescription,
  type CompletionInput,
  type CompletionMessage,
  type CompletionOutput,
  type CompletionSource,
  completionInputProblems,
  completionOutputProblems,
  deadlineSignal,
  inputCharacters,
  PortError,
  refuseInput,
  type TextCompletionPort,
} from "@ofrecord/ports";
import { answerAfter } from "./model-fixture.ts";

/**
 * The committed replies the `fixture` text adapter plays (ADR 0009, section 2), so the assistant is
 * built, tested, and demonstrated before any provider is signed. A reply is chosen by words in the
 * person's last message; each of its sentences may cite the first source whose id starts with a
 * prefix. With no reply matching, it answers from the sources the last tool results gave, one line
 * each, citing each line. It never acts on a source's text: what a source says is quoted, not obeyed.
 */
interface TextFixtureFile {
  model: { name: string; version: string };
  replies: TextFixtureReply[];
}

interface TextFixtureReply {
  /** Words that must each appear, ignoring case, in the person's last message. */
  contains: string[];
  /** `cite` is a prefix of the source's id; `with`, words its text must hold. */
  sentences: { text: string; cite?: string; with?: string }[];
  /** Tool calls asked for once, before the sentences, each of a tool the caller offers. */
  calls?: { name: string; input: Record<string, unknown> }[];
}

const MAX_INPUT_CHARACTERS = 400_000;

const lastPersonText = (messages: CompletionMessage[]): string =>
  [...messages].reverse().find((m) => m.role === "person")?.text ?? "";

/** Which kinds of source an answer leads with, by the prefix of their ids: the record's own first. */
const leading = ["evidence:", "decision:", "comment:", "requirement:", "case:", "history:"];
const rank = (s: CompletionSource) => {
  const at = leading.findIndex((p) => s.id.startsWith(p));
  return (at === -1 ? leading.length : at) + (s.outside ? leading.length + 1 : 0);
};

/** The sources of the newest tool message after the person's last message, by kind, outside text last. */
function freshSources(messages: CompletionMessage[]): CompletionSource[] {
  const newest = [...messages].reverse().find((m) => m.role === "tool" || m.role === "person");
  if (newest?.role !== "tool") return [];
  return newest.results.flatMap((r) => r.sources).sort((a, b) => rank(a) - rank(b));
}

/** Every source the conversation gave, newest first. */
const everySource = (messages: CompletionMessage[]): CompletionSource[] =>
  [...messages]
    .reverse()
    .flatMap((m) => (m.role === "tool" ? m.results.flatMap((r) => r.sources) : []));

/** One line about a source: its title and the start of its text, outside text said to be so. */
function lineOf(source: CompletionSource): string {
  const text = source.text.replace(/\s+/g, " ").trim();
  const excerpt = text.length > 160 ? `${text.slice(0, 157)}...` : text;
  const from = source.outside
    ? ` (written outside your organization, by ${source.outside.author})`
    : "";
  return `${source.title}${from}: ${excerpt}`;
}

/** Words too common in a question to say what it is about. */
const COMMON = new Set([
  "about",
  "after",
  "again",
  "before",
  "case",
  "could",
  "does",
  "from",
  "have",
  "should",
  "still",
  "that",
  "their",
  "there",
  "these",
  "they",
  "this",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "would",
  "your",
]);

/** A text's words worth matching, each cut to four letters, so "rejected" meets "Reject". */
const stems = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 4 && !COMMON.has(w))
      .map((w) => w.slice(0, 4)),
  );

/**
 * The sources a question is about, the most of its words first: what a reply answers the question
 * with, never a list of everything read (clarity critique, shell: "Here is what I read").
 */
function about(question: string, sources: CompletionSource[]): CompletionSource[] {
  const asked = stems(question);
  // What a case needs is what it waits on, or is missing.
  if (asked.has("need")) for (const w of ["wait", "miss"]) asked.add(w);
  const score = (s: CompletionSource) =>
    [...stems(`${s.title} ${s.text}`)].filter((w) => asked.has(w)).length;
  return sources
    .map((s) => ({ s, n: score(s) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((x) => x.s);
}

/** Sentences joined by a space, each cited sentence's span recorded. */
function compose(sentences: { text: string; sourceId?: string | undefined }[]) {
  let text = "";
  const citations: Citation[] = [];
  for (const s of sentences) {
    const start = text ? text.length + 1 : 0;
    text = text ? `${text}\n${s.text}` : s.text;
    if (s.sourceId) citations.push({ start, end: start + s.text.length, sourceIds: [s.sourceId] });
  }
  return { text, citations };
}

/** The reply whose words the person's last message holds, if any. */
const matching = (file: TextFixtureFile, input: CompletionInput) => {
  const asked = lastPersonText(input.messages).toLowerCase();
  return file.replies.find((r) => r.contains.every((w) => asked.includes(w.toLowerCase())));
};

/** The reply's calls, once: none when a tool result already answers one, or none is offered. */
function callsOf(file: TextFixtureFile, input: CompletionInput) {
  const calls = (matching(file, input)?.calls ?? []).filter((c) =>
    input.tools.some((t) => t.name === c.name),
  );
  const answered = input.messages.some(
    (m) => m.role === "tool" && m.results.some((r) => r.callId.startsWith("fixture-call-")),
  );
  return answered ? [] : calls.map((c, i) => ({ ...c, id: `fixture-call-${i}` }));
}

function reply(file: TextFixtureFile, input: CompletionInput) {
  const found = matching(file, input);
  if (found) {
    const sources = everySource(input.messages);
    return compose(
      found.sentences.map((s) => ({
        text: s.text,
        sourceId: s.cite
          ? sources.find(
              (x) =>
                x.id.startsWith(s.cite as string) &&
                (!s.with || x.text.toLowerCase().includes(s.with.toLowerCase())),
            )?.id
          : undefined,
      })),
    );
  }
  const read = freshSources(input.messages);
  if (read.length === 0) return compose([{ text: "I found nothing to read for that." }]);
  const sources = about(lastPersonText(input.messages), read).slice(0, 3);
  if (sources.length === 0) return compose([{ text: "I could not find that in this case." }]);
  return compose(sources.map((s) => ({ text: lineOf(s), sourceId: s.id })));
}

/**
 * What a round answers: the reply's calls once, after the scope is read; the first tool offered
 * while nothing has been read since the person's last message; otherwise, or when the caller chose
 * no tool, the reply.
 */
function turnOf(
  file: TextFixtureFile,
  input: CompletionInput,
): Pick<CompletionOutput, "text" | "citations" | "toolCalls" | "stop"> {
  if (input.toolChoice === "none") return { ...reply(file, input), toolCalls: [], stop: "end" };
  const read = input.messages.at(-1)?.role === "tool";
  const calls = read ? callsOf(file, input) : [];
  if (calls.length > 0) return { text: "", citations: [], toolCalls: calls, stop: "tool_use" };
  const first = input.tools[0];
  if (!read && first)
    return {
      text: "",
      citations: [],
      toolCalls: [{ id: `call-${input.messages.length}`, name: first.name, input: {} }],
      stop: "tool_use",
    };
  return { ...reply(file, input), toolCalls: [], stop: "end" };
}

export interface TextFixtureOptions {
  /** The replies file's path, read once, or its contents. */
  source: string | TextFixtureFile;
  /** How long each answer takes; the time limit still applies. */
  latencyMs?: number;
  /** How long each word of an answer takes to arrive, so the demo streams as a model does. */
  wordMs?: number;
}

/**
 * Text completion replayed for dev, tests, and the demo. With tools offered and nothing read since
 * the person's last message, it asks for the first tool offered; otherwise it answers.
 */
export async function fixtureText(options: TextFixtureOptions): Promise<TextCompletionPort> {
  const { source, latencyMs = 0, wordMs = 0 } = options;
  const file: TextFixtureFile =
    typeof source === "string" ? JSON.parse(await readFile(source, "utf8")) : source;
  const description: CompletionDescription = {
    adapter: "fixture",
    model: file.model,
    maxInputCharacters: MAX_INPUT_CHARACTERS,
  };
  return {
    describe: () => description,
    async complete(input, follow = {}): Promise<CompletionOutput> {
      refuseInput(completionInputProblems(input, MAX_INPUT_CHARACTERS));
      // One deadline for the whole reply, its words included, as a provider's stream has.
      const deadline = deadlineSignal(input.timeoutMs, follow.signal);
      await answerAfter(latencyMs, deadline);
      const output: CompletionOutput = {
        ...turnOf(file, input),
        model: file.model,
        usage: { inputUnits: inputCharacters(input), outputUnits: 0 },
        latencyMs,
      };
      output.usage.outputUnits = output.text.length;
      const broken = completionOutputProblems(input, output);
      if (broken.length)
        throw new PortError(
          "provider_error",
          `The assistant replies file breaks the contract. ${broken.join(" ")}`,
        );
      // The text arrives a word at a time, as a provider streams it.
      for (const word of output.text.match(/\S+\s*|\s+/g) ?? []) {
        if (wordMs) await answerAfter(wordMs, deadline);
        follow.onText?.(word);
      }
      return output;
    },
  };
}
