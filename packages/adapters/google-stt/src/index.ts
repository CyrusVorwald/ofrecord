import { type ClientHttp2Session, type ClientHttp2Stream, connect } from "node:http2";
import {
  AUDIO_BYTES_PER_MS,
  accessTokenOf,
  type CaptureChannel,
  eventStream,
  type FinalSegment,
  heldToken,
  PortError,
  type PortErrorCode,
  refuseInput,
  type TranscriptionDescription,
  type TranscriptionEvent,
  type TranscriptionPort,
  type TranscriptionSession,
  transcriptionInputProblems,
  vendorClient,
} from "@ofrecord/ports";
import { audioRequest, CHIRP, configRequest, recognizerOf, resultsOf } from "./messages.ts";

export { CHIRP } from "./messages.ts";

/**
 * Google Cloud Speech-to-Text v2, Chirp 3, streaming, in the US (ADR 0009, section 4): the API
 * relays each capture channel's audio as its own `StreamingRecognize` call, gRPC over HTTP/2, to
 * `us-speech.googleapis.com` with the inline recognizer, so nothing the request names can turn the
 * provider's data logging on (it stays off unless the project opts in, which the SaaS project never
 * does). Google ends a stream after about five minutes, so each is ended and a fresh one started
 * before then, its times counted on from where the last left off. No error carries the token,
 * audio, or anything Google sent.
 */
export interface GoogleTranscriptionOptions {
  /** `GOOGLE_STT_PROJECT`, the Google Cloud project the recognizer runs in. */
  project: string;
  /**
   * An access token for development; otherwise the metadata server's, which a workload on Google
   * Cloud is given with no key.
   */
  accessToken?: string;
  metadataUrl?: string;
  /** The host, for tests; Google's regional host when absent. */
  url?: string;
  /**
   * How much audio one stream carries before it ends at its next final and the next is started;
   * it ends regardless `ROLL_OVER_GRACE_MS` after.
   */
  rollOverMs?: number;
  /** How long a write may wait for Google to read, and the last finals after `end`. */
  drainTimeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * A stream rolls over at its first final after four minutes of audio, so the cut falls between
 * utterances, and at the latest after this many more: Google's limit is about 305 seconds.
 */
const ROLL_OVER_MS = 240_000;
const ROLL_OVER_GRACE_MS = 50_000;
/** A held token is renewed beside the call once fewer than this many milliseconds are left. */
const RENEW_WITHIN_MS = 300_000;
/** A held token no longer serves once fewer than this many milliseconds are left. */
const SERVES_UNTIL_MS = 60_000;
/** The largest gRPC message the adapter reads. */
const MAX_MESSAGE_BYTES = 4_000_000;

const failed = (what: string) => new PortError("provider_error", `Speech-to-Text ${what}.`);
const late = (what: string) => new PortError("timeout", `Speech-to-Text did not ${what} in time.`);

const description: TranscriptionDescription = {
  adapter: "google-stt",
  model: { name: CHIRP.model, version: "speech-v2" },
  takes: "audio",
};

/** The metadata server's access token for the workload's service account, renewed before it ends. */
function metadataTokens(metadataUrl: string): () => Promise<string> {
  const metadata = vendorClient({ who: "metadata server", timeoutMs: 10_000 });
  const url = `${metadataUrl}/computeMetadata/v1/instance/service-accounts/default/token`;
  const clock = { now: () => new Date() };
  const token = heldToken(
    async () => {
      const answered = await metadata.ok(url, { headers: { "Metadata-Flavor": "Google" } });
      return accessTokenOf(answered.json(), "metadata server", Date.now());
    },
    { advisoryMs: RENEW_WITHIN_MS, mandatoryMs: SERVES_UNTIL_MS, clock },
  );
  return token.get;
}

/** A gRPC message frame: not compressed, its length, its bytes. */
function frame(message: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + message.length);
  new DataView(out.buffer).setUint32(1, message.length);
  out.set(message, 5);
  return out;
}

/** Reads gRPC message frames from a stream's data, however its chunks split them. */
function frames(onMessage: (m: Uint8Array) => void) {
  let buffer = new Uint8Array(0);
  return (chunk: Uint8Array) => {
    const joined = new Uint8Array(buffer.length + chunk.length);
    joined.set(buffer);
    joined.set(chunk, buffer.length);
    buffer = joined;
    while (buffer.length >= 5) {
      const view = new DataView(buffer.buffer, buffer.byteOffset);
      const length = view.getUint32(1);
      if (buffer[0] !== 0 || length > MAX_MESSAGE_BYTES) throw failed("sent a message it may not");
      if (buffer.length < 5 + length) return;
      onMessage(buffer.slice(5, 5 + length));
      buffer = buffer.slice(5 + length);
    }
  };
}

/** The port's code for a gRPC status (google.aip.dev/194), the rest `provider_error`. */
const GRPC_CODES: Record<string, PortErrorCode> = {
  "3": "invalid_request",
  "5": "invalid_request",
  "7": "access_revoked",
  "8": "rate_limited",
  "16": "access_revoked",
};

/** A gRPC status as the port's error: a deadline is `timeout`; none names Google's message. */
const statusError = (status: string | undefined) =>
  status === "4"
    ? late("answer")
    : new PortError(
        GRPC_CODES[status ?? ""] ?? "provider_error",
        `Speech-to-Text ended the stream (status ${status ?? "none"}).`,
      );

/** One channel's place: its stream, where the stream's audio began, and how far the channel has gone. */
/** One stream of a channel: where it started, what it was sent, and where its last final ended. */
interface Stream {
  stream: ClientHttp2Stream;
  baseMs: number;
  sentBytes: number;
  /** Its own, so a final the stream before sends late moves no other stream's clock. */
  lastEndMs: number;
}

interface Lane {
  current: Stream | null;
  positionMs: number;
}

/**
 * Built at startup, which asks for the first token so the first session need not wait for it. When
 * none comes, that is logged and the port is still built: each stream asks again, and the session's
 * first write is refused with the metadata server's own port error until a token comes (quality api
 * C-5).
 */
export async function googleTranscription(
  options: GoogleTranscriptionOptions,
): Promise<TranscriptionPort> {
  const fixed = options.accessToken;
  const token = fixed
    ? async () => fixed
    : metadataTokens(options.metadataUrl ?? "http://metadata.google.internal");
  await token().catch((error: Error) => {
    (options.log ?? console.error)(
      `No token yet for capture: each session asks for one until it comes. ${error.message}`,
    );
  });
  return {
    describe: () => description,
    open: (open) => googleSession(options, token, open.language, open.offsetMs ?? {}),
  };
}

function googleSession(
  o: GoogleTranscriptionOptions,
  token: () => Promise<string>,
  language: string,
  offsetMs: Partial<Record<CaptureChannel, number>>,
): TranscriptionSession {
  const events = eventStream<TranscriptionEvent>();
  const drainMs = o.drainTimeoutMs ?? 30_000;
  const lanes = new Map<CaptureChannel, Lane>();
  const open: Promise<void>[] = [];
  const rollOverMs = o.rollOverMs ?? ROLL_OVER_MS;
  /** The session new streams open on; one Google sent a GOAWAY is left to drain. */
  let client: ClientHttp2Session | undefined;
  const sessions = new Set<ClientHttp2Session>();
  let state: "open" | "ending" | "closed" = "open";
  let failure: PortError | null = null;

  const fail = (error: PortError) => {
    if (state === "closed") return;
    failure = error;
    state = "closed";
    events.fail(error);
    for (const s of sessions) s.destroy();
  };
  /**
   * The session to open a stream on: a new one once the last has closed, or Google asked with a
   * GOAWAY for a new connection, which is a graceful signal, not a failure; the old session's
   * streams finish on it as it drains.
   */
  const session = () => {
    if (!client || client.closed || client.destroyed) {
      const opened = connect(o.url ?? `https://${CHIRP.host}`);
      opened.on("error", () => fail(failed("could not be reached")));
      opened.on("goaway", () => {
        if (client === opened) client = undefined;
      });
      opened.on("close", () => sessions.delete(opened));
      sessions.add(opened);
      client = opened;
    }
    return client;
  };

  /** Past its roll-over mark, a stream ends between utterances, at a final; the next write starts one. */
  const rollAtFinal = (lane: Lane, s: Stream) => {
    if (lane.current !== s || s.sentBytes / AUDIO_BYTES_PER_MS < rollOverMs) return;
    lane.current = null;
    s.stream.end();
  };

  const heard = (channel: CaptureChannel, lane: Lane, s: Stream) => (m: Uint8Array) => {
    for (const r of resultsOf(m)) {
      const said = r.transcript.trim();
      if (!said) continue;
      if (!r.isFinal) {
        events.push({ kind: "interim", channel, text: said });
        continue;
      }
      const endsMs = s.baseMs + r.endMs;
      const segment: FinalSegment = {
        startsMs: Math.min(Math.max(s.lastEndMs, s.baseMs), endsMs),
        endsMs,
        text: said,
        channel,
        speakerLabel: null,
        speakerSource: "channel",
        model: description.model,
      };
      s.lastEndMs = endsMs;
      events.push({ kind: "final", segment });
      rollAtFinal(lane, s);
    }
  };

  /** Starts a stream for `channel` at its present place; resolves once Google ended it. */
  const start = async (channel: CaptureChannel, lane: Lane) => {
    const headers = {
      ":method": "POST",
      ":path": CHIRP.path,
      "content-type": "application/grpc",
      te: "trailers",
      authorization: `Bearer ${await token()}`,
      "x-goog-request-params": `recognizer=${encodeURIComponent(recognizerOf(o.project))}`,
    };
    const stream = session().request(headers);
    const s: Stream = { stream, baseMs: lane.positionMs, sentBytes: 0, lastEndMs: lane.positionMs };
    lane.current = s;
    const read = frames(heard(channel, lane, s));
    stream.write(frame(configRequest(o.project, language)));
    const done = new Promise<void>((resolve, reject) => {
      let status: string | undefined;
      stream.on("response", (h) => {
        status = (h["grpc-status"] as string | undefined) ?? status;
      });
      stream.on("trailers", (h) => {
        status = h["grpc-status"] as string | undefined;
      });
      stream.on("data", (chunk: Uint8Array) => {
        try {
          read(chunk);
        } catch (error) {
          reject(error instanceof PortError ? error : failed("sent a malformed message"));
          stream.close();
        }
      });
      stream.on("error", () => reject(failed("could not be reached")));
      stream.on("close", () => (status === "0" ? resolve() : reject(statusError(status))));
    });
    done.catch((error: PortError) => {
      if (state !== "closed") fail(error);
    });
    open.push(done);
  };

  const laneOf = (channel: CaptureChannel): Lane => {
    let lane = lanes.get(channel);
    if (!lane) {
      lane = { current: null, positionMs: offsetMs[channel] ?? 0 };
      lanes.set(channel, lane);
    }
    return lane;
  };

  /**
   * Waits for the stream to take more, or refuses once Google has stopped reading. Whichever comes
   * first removes every listener and the timer, so a stream that waits often keeps none of them
   * (runtime audit R2-8).
   */
  const drained = (stream: ClientHttp2Stream) =>
    new Promise<void>((resolve, reject) => {
      // A stream ended at a final while it waited has taken all it will.
      const events = ["drain", "finish", "close"] as const;
      const done = (settle: () => void) => () => {
        clearTimeout(timer);
        for (const event of events) stream.off(event, taken);
        settle();
      };
      const taken = done(resolve);
      const timer = setTimeout(
        done(() => reject(late("read the audio"))),
        drainMs,
      );
      for (const event of events) stream.on(event, taken);
    });

  const settle = async () => {
    const timer = new Promise<never>((_, reject) =>
      setTimeout(() => reject(late("send its last segments")), drainMs).unref(),
    );
    await Promise.race([Promise.all(open), timer]);
  };

  return {
    events,
    async write(input) {
      if (state !== "open") throw new PortError("invalid_input", "The session has ended.");
      refuseInput(transcriptionInputProblems("audio", input));
      if (input.kind !== "audio") return;
      const lane = laneOf(input.channel);
      const held = lane.current;
      // No final came since the roll-over mark: the stream ends before Google's limit regardless.
      if (held && held.sentBytes / AUDIO_BYTES_PER_MS >= rollOverMs + ROLL_OVER_GRACE_MS) {
        lane.current = null;
        held.stream.end();
      }
      if (!lane.current || lane.current.stream.writableEnded) await start(input.channel, lane);
      const s = lane.current as Stream;
      s.sentBytes += input.pcm.length;
      lane.positionMs += Math.floor(input.pcm.length / AUDIO_BYTES_PER_MS);
      if (!s.stream.write(frame(audioRequest(input.pcm)))) await drained(s.stream);
      if (failure) throw failure;
    },
    async end() {
      if (state !== "open") {
        if (failure) throw failure;
        return;
      }
      state = "ending";
      for (const lane of lanes.values()) lane.current?.stream.end();
      try {
        await settle();
      } catch (error) {
        fail(error as PortError);
      }
      if (failure) throw failure;
      state = "closed";
      events.close();
      for (const s of sessions) s.close();
    },
    abort() {
      state = "closed";
      events.drop();
      for (const s of sessions) s.destroy();
    },
  };
}
