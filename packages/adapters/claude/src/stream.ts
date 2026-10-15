import { PortError } from "@ofrecord/ports";

/**
 * The Messages API's server-sent events read back into the one message a non-streaming call
 * answers (platform.claude.com, streaming messages): each content block built from its start and
 * deltas, text heard as it arrives, citations and a tool call's input JSON joined, and the stop and
 * usage from `message_delta`. The caller then reads the message as it reads any other.
 */
type Json = Record<string, unknown>;

interface Block extends Json {
  type: string;
  text?: string;
  citations?: Json[];
  partial_json?: string;
  thinking?: string;
  signature?: string;
  input?: unknown;
}

const failed = (what: string) => new PortError("provider_error", `The Claude API ${what}.`);

/** Applies one delta to its block, telling `onText` of text. */
function applyDelta(block: Block, delta: Json, onText?: (d: string) => void) {
  switch (delta.type) {
    case "text_delta":
      block.text = (block.text ?? "") + String(delta.text);
      onText?.(String(delta.text));
      return;
    case "citations_delta":
      block.citations = [...(block.citations ?? []), delta.citation as Json];
      return;
    case "input_json_delta":
      block.partial_json = (block.partial_json ?? "") + String(delta.partial_json);
      return;
    case "thinking_delta":
      block.thinking = (block.thinking ?? "") + String(delta.thinking);
      return;
    case "signature_delta":
      block.signature = String(delta.signature);
      return;
  }
}

/** Folds the events into the message, `null` until `message_start`. */
export class MessageBuilder {
  message: Json | null = null;
  private readonly blocks: Block[] = [];
  private readonly onText: ((d: string) => void) | undefined;
  constructor(onText?: (d: string) => void) {
    this.onText = onText;
  }

  event(type: string, data: Json): void {
    if (type === "error") throw failed("stopped with an error");
    if (type === "message_start") this.message = { ...(data.message as Json) };
    if (type === "content_block_start")
      this.blocks[Number(data.index)] = { ...(data.content_block as Block) };
    const block = this.blocks[Number(data.index)];
    if (type === "content_block_delta" && block) applyDelta(block, data.delta as Json, this.onText);
    if (type === "content_block_stop" && block?.type === "tool_use") {
      const { partial_json: raw, ...rest } = block;
      this.blocks[Number(data.index)] = {
        ...rest,
        input: raw ? JSON.parse(raw) : (block.input ?? {}),
      };
    }
    if (type === "message_delta" && this.message) {
      const delta = data.delta as Json;
      this.message = {
        ...this.message,
        ...delta,
        usage: { ...(this.message.usage as Json), ...(data.usage as Json) },
      };
    }
  }

  /** The message as a non-streaming call answers it. */
  done(): Json {
    if (!this.message) throw failed("answered a stream with no message");
    return { ...this.message, content: this.blocks.filter(Boolean) };
  }
}

/** Reads an SSE body, calling `each` with every event's name and parsed data. */
export async function readEvents(
  body: ReadableStream<Uint8Array>,
  each: (type: string, data: Json) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  const flush = (chunk: string) => {
    let type = "message";
    let data = "";
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) data += line.slice(5).trim();
    }
    if (data) each(type, JSON.parse(data) as Json);
  };
  for await (const bytes of body) {
    pending += decoder.decode(bytes, { stream: true });
    let at = pending.indexOf("\n\n");
    while (at !== -1) {
      flush(pending.slice(0, at));
      pending = pending.slice(at + 2);
      at = pending.indexOf("\n\n");
    }
  }
  if (pending.trim()) flush(pending);
}
