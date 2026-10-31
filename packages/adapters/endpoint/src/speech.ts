import {
  type CaptureChannel,
  captureChannels,
  eventStream,
  type FinalSegment,
  type ModelName,
  PortError,
  refuseInput,
  segmentProblems,
  type TranscriptionDescription,
  type TranscriptionEvent,
  type TranscriptionPort,
  type TranscriptionSession,
  transcriptionInputProblems,
} from "@ofrecord/ports";

/**
 * Speech to text from a service an agency authorizes inside its boundary (ADR 0009, section 4),
 * speaking OfRecord's speech endpoint protocol over a WebSocket (docs/deployment-profiles.md,
 * Transcription endpoint): the API connects with the bearer key, sends `start`, waits for `ready`,
 * then sends each audio frame as a binary message of one channel byte and 16 kHz PCM; the endpoint
 * answers `interim` and `final` messages, times counted from the start of that connection's audio
 * on the channel, and after the API's `end`, its last finals and `done`. No error carries the key or
 * anything the endpoint sent.
 */
export interface EndpointTranscriptionOptions {
  /** `SPEECH_ENDPOINT_URL`, `wss:` (or `ws:` in development). */
  url: string;
  /** The secret `speech-endpoint-key`, sent as a bearer token. */
  key: string;
  /**
   * The model the profile pins for the endpoint (owner, 2026-10-30; quality api C-5): what
   * `describe` answers from the start, with no call, and what each stream's `ready` must name.
   */
  model: ModelName;
  /** How long `ready` may take. */
  readyTimeoutMs?: number;
  /** How long the last finals may take after `end`. */
  drainTimeoutMs?: number;
  log?: (message: string) => void;
}

/** Bytes waiting in the socket past which a write waits: about eight seconds of one channel. */
const HIGH_WATER_BYTES = 256_000;
const WAIT_STEP_MS = 10;

type Message = Record<string, unknown>;

/** The messages that carry or close a transcript, refused before `ready` names the model. */
const transcript = new Set(["interim", "final", "done"]);

const failed = (what: string) => new PortError("provider_error", `The speech endpoint ${what}.`);
const late = (what: string) =>
  new PortError("timeout", `The speech endpoint did not ${what} in time.`);

const parse = (data: unknown): Message | null => {
  if (typeof data !== "string") return null;
  try {
    const m = JSON.parse(data);
    return m && typeof m === "object" ? (m as Message) : null;
  } catch {
    return null;
  }
};

/**
 * Node's WebSocket, undici's, which takes `headers` in its init (undici's `WebSocketInit`) beyond
 * the WHATWG constructor's protocols. The bearer goes there, so this adapter needs Node's
 * WebSocket; the contract test proves the header arrives.
 */
type NodeWebSocket = new (url: string, init: { headers: Record<string, string> }) => WebSocket;

const connect = (o: EndpointTranscriptionOptions) =>
  new (WebSocket as unknown as NodeWebSocket)(o.url, {
    headers: { Authorization: `Bearer ${o.key}` },
  });

/** A final message as the port's segment, its times past the channel's offset; null when malformed. */
function segmentOf(m: Message, model: ModelName, offset: (c: CaptureChannel) => number) {
  const channel = m.channel as CaptureChannel;
  if (!captureChannels.includes(channel)) return null;
  const segment: FinalSegment = {
    startsMs: Number(m.start_ms) + offset(channel),
    endsMs: Number(m.end_ms) + offset(channel),
    text: String(m.text ?? "").trim(),
    channel,
    speakerLabel: null,
    speakerSource: "channel",
    model,
  };
  return segmentProblems(segment).length ? null : segment;
}

/**
 * Built from the profile's pinned model, with no call at startup, so an endpoint that is down when
 * the process starts fails only the sessions opened while it is down (owner, 2026-10-30; quality
 * api C-5). Each stream's `ready` must name the pinned model; one naming another is logged and the
 * stream refused, naming both.
 */
export function endpointTranscription(options: EndpointTranscriptionOptions): TranscriptionPort {
  const description: TranscriptionDescription = {
    adapter: "endpoint",
    model: options.model,
    takes: "audio",
  };
  return {
    describe: () => description,
    open: (open) => endpointSession(options, description, open.language, open.offsetMs ?? {}),
  };
}

const named = (m: ModelName) => `${m.name} version ${m.version}`;

function endpointSession(
  o: EndpointTranscriptionOptions,
  description: TranscriptionDescription,
  language: string,
  offsetMs: Partial<Record<CaptureChannel, number>>,
): TranscriptionSession {
  const stream = eventStream<TranscriptionEvent>();
  const ws = connect(o);
  ws.binaryType = "arraybuffer";
  let state: "open" | "ending" | "closed" = "open";
  let failure: PortError | null = null;
  let onDone: (() => void) | undefined;
  /** Whether `ready` has named the pinned model: until then no transcript is taken (C-5). */
  let verified = false;
  let notReady: ((error: PortError) => void) | undefined;
  const offset = (c: CaptureChannel) => offsetMs[c] ?? 0;
  const fail = (error: PortError) => {
    if (state === "closed") return;
    failure = error;
    state = "closed";
    notReady?.(error);
    stream.fail(error);
    onDone?.();
    ws.close();
  };
  const ready = new Promise<void>((resolve, reject) => {
    notReady = reject;
    const timer = setTimeout(() => reject(late("become ready")), o.readyTimeoutMs ?? 10_000);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          type: "start",
          language,
          encoding: "linear16",
          sample_rate_hertz: 16_000,
          offset_ms: offsetMs,
        }),
      );
    const handlers: Record<string, (m: Message) => void> = {
      ready: (m) => {
        clearTimeout(timer);
        const model = m.model as Partial<ModelName> | undefined;
        const said = { name: String(model?.name ?? ""), version: String(model?.version ?? "") };
        const pinned = description.model;
        if (said.name === pinned.name && said.version === pinned.version) {
          verified = true;
          return resolve();
        }
        const message = `The speech endpoint is ready as ${named(said)}, and the profile pins ${named(pinned)}.`;
        (o.log ?? console.error)(message);
        reject(new PortError("provider_error", message));
      },
      interim: (m) => {
        if (captureChannels.includes(m.channel as CaptureChannel))
          stream.push({
            kind: "interim",
            channel: m.channel as CaptureChannel,
            text: String(m.text ?? ""),
          });
      },
      final: (m) => {
        const segment = segmentOf(m, description.model, offset);
        if (segment) stream.push({ kind: "final", segment });
        else fail(failed("sent a final that is not a segment"));
      },
      done: () => {
        state = "closed";
        stream.close();
        onDone?.();
        ws.close();
      },
      error: () => fail(failed("refused the stream")),
    };
    ws.onmessage = (e) => {
      const m = parse(e.data);
      if (!(m && typeof m.type === "string" && Object.hasOwn(handlers, m.type))) return;
      // A transcript before `ready` named the model would carry a model no one verified.
      if (!verified && transcript.has(m.type))
        return fail(failed("sent a transcript before it named its model"));
      handlers[m.type]?.(m);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      const error = failed("could not be reached");
      reject(error);
      fail(error);
    };
    ws.onclose = () => {
      if (state !== "closed") fail(failed("closed the stream before it was done"));
    };
  });
  ready.catch((error: PortError) => fail(error));

  /** Waits while the socket holds more than its share, failing once the endpoint stops reading. */
  const drained = async () => {
    const until = Date.now() + (o.drainTimeoutMs ?? 30_000);
    while (ws.bufferedAmount > HIGH_WATER_BYTES) {
      if (Date.now() > until) throw late("read the audio");
      await new Promise((r) => setTimeout(r, WAIT_STEP_MS));
    }
  };

  return {
    events: stream,
    async write(input) {
      if (state !== "open") throw new PortError("invalid_input", "The session has ended.");
      refuseInput(transcriptionInputProblems("audio", input));
      await ready;
      if (failure) throw failure;
      if (input.kind !== "audio") return;
      const frame = new Uint8Array(input.pcm.length + 1);
      frame[0] = input.channel;
      frame.set(input.pcm, 1);
      ws.send(frame);
      await drained();
    },
    async end() {
      if (state !== "open") {
        if (failure) throw failure;
        return;
      }
      state = "ending";
      await ready;
      const done = new Promise<void>((resolve) => {
        onDone = resolve;
      });
      ws.send(JSON.stringify({ type: "end" }));
      const timer = setTimeout(
        () => fail(late("send its last segments")),
        o.drainTimeoutMs ?? 30_000,
      );
      await done;
      clearTimeout(timer);
      if (failure) throw failure;
    },
    abort() {
      state = "closed";
      stream.drop();
      onDone?.();
      ws.close();
    },
  };
}
