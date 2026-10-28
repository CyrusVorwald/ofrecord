import { randomBytes } from "node:crypto";
import {
  AUDIO_BYTES_PER_MS,
  AUDIO_FRAME_MAX_BYTES,
  type CaptureChannel,
  captureChannels,
  type FinalSegment,
  type TranscriptionInput,
  type TranscriptionPort,
  type TranscriptionSession,
} from "@ofrecord/ports";
import type { CaptureControl, CaptureGrant, ServiceDeps } from "../registry/definition.ts";
import { type CaptureStore, captureStore, type Watermarks } from "./capture-store.ts";

/**
 * The capture relay (ADR 0009, section 4; ADR 0018, section 3): one stream per Meeting from the
 * capturing person's browser or desktop app to the profile's transcription adapter. The client
 * talks only to OfRecord. Interim text goes back to the client and nowhere else; final segments
 * are held and written every minute and when capture pauses, stops, or the client goes, as
 * Granola's transcription session writes its queue (DECISIONS.md, ADR 0018 group). A client that
 * comes back is told, per channel, how far the stored transcript reaches, and replays its audio
 * from there; whatever it sends again is not transcribed twice, and the database keeps one segment
 * per channel and start whatever arrives.
 *
 * The transport is the API's: this module sees a socket as `CaptureSocket`, so its tests drive it
 * without one.
 */
export interface CaptureSocket {
  send(message: RelayMessage): void;
  close(code: number, reason: string): void;
  /** Stops reading from the client, so TCP holds it back; `resume` reads again. */
  pause(): void;
  resume(): void;
  /** Bytes queued to the client and not yet sent. */
  buffered(): number;
}

export type RelayMessage =
  | { type: "ready"; resume_from_ms: Watermarks; takes: "audio" | "text"; adapter: string }
  | { type: "interim"; channel: CaptureChannel | null; text: string }
  | {
      type: "final";
      channel: CaptureChannel | null;
      starts_ms: number;
      ends_ms: number;
      text: string;
    }
  | {
      type: "saved";
      segments: { id: string; sequence: number; channel: number | null; starts_ms: number }[];
      saved_through_ms: Watermarks;
    }
  | { type: "state"; capture_state: "capturing" | "paused" | "ended" }
  | { type: "degraded"; message: string }
  | { type: "recovered" }
  | { type: "error"; message: string };

export interface CaptureConnection {
  /** One message from the client: an audio frame, or a device's final text as JSON. */
  receive(data: Uint8Array, binary: boolean): void;
  /** The client went: the last finals are drained and written. */
  closed(): Promise<void>;
}

export interface RelayOptions {
  /** How often held finals are written (DECISIONS.md: every 60 seconds). */
  flushEveryMs?: number;
  /** How long a token may wait for its connection. */
  tokenTtlMs?: number;
  log?: (message: string, error?: unknown) => void;
}

/** Bytes of audio waiting for the adapter past which the client is held back, and when it is let go. */
export const HOLD_BACK_BYTES = 1_000_000;
const LET_GO_BYTES = 256_000;
/** Past this, a client that ignores being held back is closed. */
const MOST_WAITING_BYTES = 4_000_000;
/** Bytes queued to the client past which interim text is not sent; finals always are. */
const INTERIM_DROP_BYTES = 256_000;
/** A gap in a channel's audio up to this is heard as silence; a longer one restarts the stream there. */
const SILENCE_FILL_MS = 2_000;
const FRAME_HEADER_BYTES = 5;
/**
 * Audible audio that may pass with nothing transcribed before the capture is marked degraded:
 * Granola's liveness timeout for its streaming provider (`transcription_liveness_timeout_seconds`,
 * 30 s for Deepgram), counted only over audio louder than silence, so a quiet room is no alarm.
 */
const SILENT_TRANSCRIPT_MS = 30_000;
/** Root mean square of the samples, as a share of full scale, above which audio counts as audible. */
const AUDIBLE_RMS = 0.01;

/** Whether 16-bit PCM is louder than silence, read from every fourth sample. */
function audible(pcm: Uint8Array): boolean {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sum = 0;
  let n = 0;
  for (let at = 0; at + 1 < pcm.length; at += 8) {
    const v = view.getInt16(at, true) / 32768;
    sum += v * v;
    n += 1;
  }
  return n > 0 && Math.sqrt(sum / n) >= AUDIBLE_RMS;
}

/** Socket close codes the client reads. */
export const CLOSE = {
  done: 1000,
  failed: 1011,
  overloaded: 1008,
  replaced: 4000,
  token: 4401,
  notCapturing: 4409,
} as const;

interface Stream {
  receive(data: Uint8Array, binary: boolean): void;
  settle(state: "paused" | "capturing" | "ended"): Promise<void>;
  /** Drains and writes what it holds, then closes its socket with `code`. */
  finish(code: number, reason: string): Promise<void>;
  /** Drops everything at once: a crash, as the chaos test makes one. */
  drop(): void;
  flush(): Promise<void>;
}

export interface CaptureRelay extends CaptureControl {
  connect(
    token: string,
    meetingId: string,
    socket: CaptureSocket,
  ): Promise<CaptureConnection | null>;
  /** Writes every stream's held finals now. */
  flushAll(): Promise<void>;
  /** Every stream drained, written, and closed: the process's shutdown. */
  close(): Promise<void>;
  /** Every stream and token dropped with nothing written: what a crash leaves (chaos tests). */
  abandon(): void;
}

/**
 * Calls run one after another for each key, whatever earlier ones answered: `run` starts `fn` once
 * every earlier call for `key` has settled, and `size` counts the keys still queued (service E-15).
 */
export function keyedSerial() {
  const queues = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const before = queues.get(key) ?? Promise.resolve();
      const next = before.then(fn, fn);
      // The key is forgotten once its newest call settles, so the map holds only keys at work.
      const forget = () => {
        if (queues.get(key) === tail) queues.delete(key);
      };
      const tail: Promise<void> = next.then(forget, forget);
      queues.set(key, tail);
      return next;
    },
    size: () => queues.size,
  };
}

export function createCaptureRelay(deps: ServiceDeps, options: RelayOptions = {}): CaptureRelay {
  const tokens = new Map<string, CaptureGrant & { expiresAt: number }>();
  const streams = new Map<string, Stream>();
  const log = options.log ?? ((m, e) => console.error(m, e ?? ""));
  const flushEveryMs = options.flushEveryMs ?? 60_000;
  const timer = setInterval(() => void flushAll(), flushEveryMs);
  timer.unref();

  /** Runs `fn` after every earlier call for the same Meeting, so two connects never race. */
  const serial = keyedSerial().run;

  async function flushAll() {
    await Promise.all([...streams.values()].map((s) => s.flush()));
  }

  return {
    issue(grant) {
      const token = randomBytes(32).toString("base64url");
      const expiresAt = deps.clock.now().getTime() + (options.tokenTtlMs ?? 120_000);
      for (const [t, g] of tokens) if (g.expiresAt < deps.clock.now().getTime()) tokens.delete(t);
      tokens.set(token, { ...grant, expiresAt });
      return { token, expiresAt: new Date(expiresAt) };
    },
    async settle(meetingId, state) {
      await serial(meetingId, async () => streams.get(meetingId)?.settle(state));
    },
    connect(token, meetingId, socket) {
      const grant = tokens.get(token);
      tokens.delete(token);
      if (!grant || grant.meetingId !== meetingId || grant.expiresAt < deps.clock.now().getTime()) {
        socket.close(CLOSE.token, "This capture link has expired. Start capture again.");
        return Promise.resolve(null);
      }
      // Never rejects: the API starts it with nothing waiting on it, and a rejection nothing
      // handles ends the process (quality api B-1). A failure before the stream opens (the
      // capture's read) is refused here; one after, by `open`, which also drops that stream.
      return serial(meetingId, () => open(grant, socket)).catch((error: unknown) =>
        couldNotStart(socket, error),
      );
    },
    flushAll,
    async close() {
      clearInterval(timer);
      await Promise.all(
        [...streams.values()].map((s) => s.finish(CLOSE.done, "OfRecord is restarting.")),
      );
      streams.clear();
    },
    abandon() {
      clearInterval(timer);
      for (const s of streams.values()) s.drop();
      streams.clear();
      tokens.clear();
    },
  };

  async function open(
    grant: CaptureGrant,
    socket: CaptureSocket,
  ): Promise<CaptureConnection | null> {
    const port = deps.ports.transcription;
    const store = captureStore(deps, grant);
    const at = port && (await store.capturing());
    if (!(port && at)) {
      socket.close(CLOSE.notCapturing, "This meeting is not being captured.");
      return null;
    }
    await streams.get(grant.meetingId)?.finish(CLOSE.replaced, "Capture moved to another window.");
    const stream = openStream({ port, store, socket, start: at, log });
    streams.set(grant.meetingId, stream);
    try {
      const takes = port.describe().takes === "text" ? "text" : "audio";
      socket.send({
        type: "ready",
        resume_from_ms: at.watermarks,
        takes,
        adapter: port.describe().adapter,
      });
    } catch (error) {
      // No stream is left registered with its flush and its adapter session for a socket gone,
      // even when closing the socket throws too. The client hears why first; the drop's own close
      // after it changes nothing it heard.
      try {
        return couldNotStart(socket, error);
      } finally {
        if (streams.get(grant.meetingId) === stream) streams.delete(grant.meetingId);
        stream.drop();
      }
    }
    return {
      receive: (data, binary) => stream.receive(data, binary),
      closed: () =>
        serial(grant.meetingId, async () => {
          if (streams.get(grant.meetingId) !== stream) return;
          streams.delete(grant.meetingId);
          await stream.finish(CLOSE.done, "Capture ended.");
        }).catch((error: unknown) => {
          log("Capture did not end cleanly.", error);
        }),
    };
  }

  /** A capture that failed to start: logged, its socket closed for the client to start again. */
  function couldNotStart(socket: CaptureSocket, error: unknown): null {
    log("Capture could not start.", error);
    socket.close(CLOSE.failed, "Capture could not start. Start capture again.");
    return null;
  }
}

/** An audio frame: its channel, where in the capture its first sample is, and its samples. */
function readFrame(
  data: Uint8Array,
): { channel: CaptureChannel; offsetMs: number; pcm: Uint8Array } | null {
  if (
    data.length < FRAME_HEADER_BYTES + 2 ||
    data.length > FRAME_HEADER_BYTES + AUDIO_FRAME_MAX_BYTES
  )
    return null;
  const channel = data[0] as CaptureChannel;
  const pcm = data.subarray(FRAME_HEADER_BYTES);
  if (!captureChannels.includes(channel) || pcm.length % 2) return null;
  const offsetMs = new DataView(data.buffer, data.byteOffset + 1, 4).getUint32(0);
  return { channel, offsetMs, pcm };
}

/** A frame as the client writes one. */
export function writeFrame(channel: CaptureChannel, offsetMs: number, pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(FRAME_HEADER_BYTES + pcm.length);
  out[0] = channel;
  new DataView(out.buffer).setUint32(1, offsetMs);
  out.set(pcm, FRAME_HEADER_BYTES);
  return out;
}

/** A device's final text, as the client sends it. */
function deviceSegment(data: Uint8Array): TranscriptionInput | null {
  try {
    const m = JSON.parse(new TextDecoder().decode(data));
    if (m?.type !== "segment") return null;
    const segment = { channel: m.channel, startsMs: m.starts_ms, endsMs: m.ends_ms, text: m.text };
    return { kind: "text", segment: m.model ? { ...segment, model: m.model } : segment };
  } catch {
    return null;
  }
}

interface StreamInput {
  port: TranscriptionPort;
  store: CaptureStore;
  socket: CaptureSocket;
  start: { watermarks: Watermarks };
  log: (message: string, error?: unknown) => void;
}

type Frame = NonNullable<ReturnType<typeof readFrame>>;
/** What waits for the adapter, in the order it came: an audio frame, or a device's segment. */
type Work = { kind: "audio"; frame: Frame } | { kind: "text"; input: TranscriptionInput };
const bytesOf = (w: Work) => (w.kind === "audio" ? w.frame.pcm.length : 0);

/** Whole samples of `ms` milliseconds of audio, in bytes. */
const samplesIn = (ms: number) => Math.round((ms * AUDIO_BYTES_PER_MS) / 2) * 2;

/**
 * The audio of `frame` the adapter has not heard on its channel, which reached `at`: none when it
 * all was, the unheard part when some was, silence and then the frame for a short gap, and
 * `restart` for a longer one.
 */
function unheard(frame: Frame, at: number): Uint8Array | "restart" | null {
  const ms = frame.pcm.length / AUDIO_BYTES_PER_MS;
  if (frame.offsetMs + ms <= at) return null;
  if (frame.offsetMs <= at) return frame.pcm.subarray(samplesIn(at - frame.offsetMs));
  const gap = frame.offsetMs - at;
  if (gap > SILENCE_FILL_MS) return "restart";
  const filled = new Uint8Array(samplesIn(gap) + frame.pcm.length);
  filled.set(frame.pcm, samplesIn(gap));
  return filled;
}

function openStream({ port, store, socket, start, log }: StreamInput): Stream {
  /** How far each channel's audio has reached the adapter, been heard as finals, and been written. */
  const position: Watermarks = { ...start.watermarks };
  const heard: Watermarks = { ...start.watermarks };
  const saved: Watermarks = { ...start.watermarks };
  const pending: FinalSegment[] = [];
  const waiting: Work[] = [];
  let waitingBytes = 0;
  /** `ending`: no more input, while what came before is heard and written. */
  let state: "capturing" | "paused" | "ending" | "ended" = "capturing";
  let session: TranscriptionSession | null = null;
  let pump: Promise<void> = Promise.resolve();
  let writing: Promise<void> | null = null;
  let held = false;
  let flushing: Promise<void> = Promise.resolve();

  const send = (m: RelayMessage) => {
    if (state !== "ended") socket.send(m);
  };

  /** A final the adapter heard: kept unless it repeats what was already heard on its channel. */
  const hear = (s: FinalSegment) => {
    if (s.channel !== null) {
      if (s.startsMs < heard[s.channel]) return;
      heard[s.channel] = Math.max(heard[s.channel], s.endsMs);
    }
    pending.push(s);
    send({
      type: "final",
      channel: s.channel,
      starts_ms: s.startsMs,
      ends_ms: s.endsMs,
      text: s.text,
    });
  };

  /**
   * The watchdog (ADR 0018, section 3): audible audio with nothing transcribed for
   * `SILENT_TRANSCRIPT_MS` marks the capture degraded and tells the capturer plainly; any transcript
   * clears it. Nothing is dropped meanwhile: the adapter keeps every frame, and the client keeps
   * its buffer, since nothing past the last write is saved.
   */
  let audibleSinceHeard = 0;
  let degraded = false;
  const mark = (on: boolean) => {
    degraded = on;
    send(
      on
        ? { type: "degraded", message: "Audio is arriving but nothing is being transcribed." }
        : { type: "recovered" },
    );
    void store
      .degraded(on)
      .catch((error: unknown) => log("The degraded mark was not written.", error));
  };
  const listened = (pcm: Uint8Array) => {
    if (!audible(pcm)) return;
    audibleSinceHeard += pcm.length / AUDIO_BYTES_PER_MS;
    if (!degraded && audibleSinceHeard >= SILENT_TRANSCRIPT_MS) mark(true);
  };
  const transcribed = () => {
    audibleSinceHeard = 0;
    if (degraded) mark(false);
  };

  const startSession = () => {
    const opened = port.open({ language: "en-US", offsetMs: { ...position } });
    session = opened;
    pump = (async () => {
      for await (const e of opened.events) {
        transcribed();
        if (e.kind === "final") hear(e.segment);
        else if (socket.buffered() < INTERIM_DROP_BYTES)
          send({ type: "interim", channel: e.channel, text: e.text });
      }
    })().catch((error: unknown) => {
      log("Transcription stopped.", error);
      send({
        type: "error",
        message: "Transcription stopped. Reconnecting picks up where it left off.",
      });
      void finish(CLOSE.failed, "Transcription stopped.");
    });
    return opened;
  };

  /** The adapter's session drained of its last finals, and closed. */
  const endSession = async () => {
    const ending = session;
    session = null;
    if (!ending) return;
    await ending.end().catch((error: unknown) => log("Transcription did not end cleanly.", error));
    await pump;
  };

  /** What a write answered: the saved line, or, where the capture stopped, the stream settled. */
  const took = (
    batch: FinalSegment[],
    { written, stopped }: Awaited<ReturnType<CaptureStore["write"]>>,
  ) => {
    if (stopped) {
      if (state === "capturing") void settleTo(stopped, false);
      return;
    }
    for (const s of batch)
      if (s.channel !== null) saved[s.channel] = Math.max(saved[s.channel], s.endsMs);
    socket.send({ type: "saved", segments: written, saved_through_ms: { ...saved } });
  };

  /**
   * Writes what the stream holds; `settled` where the server settled it to paused or ended. A
   * write that finds the capture no longer live keeps nothing, and a stream still capturing then
   * settles itself to the stored state: a settle lost after its commit, or made in another process,
   * heals at the next flush (service E-6).
   */
  const flush = (settled = false) => {
    flushing = flushing.then(async () => {
      if (!pending.length) return;
      const batch = pending.splice(0);
      try {
        took(batch, await store.write(batch, { settled }));
      } catch (error) {
        pending.unshift(...batch);
        log("Final segments could not be written; they are tried again.", error);
      }
    });
    return flushing;
  };

  /** One waiting item to the adapter: a long gap first drains the stream and starts it again there. */
  const handle = async (w: Work) => {
    if (w.kind === "text") return (session ?? startSession()).write(w.input);
    const { channel, offsetMs, pcm } = w.frame;
    const fresh = unheard(w.frame, position[channel]);
    if (fresh === null) return;
    let audio = fresh;
    if (fresh === "restart") {
      await endSession();
      position[channel] = offsetMs;
      heard[channel] = Math.max(heard[channel], offsetMs);
      audio = pcm;
    }
    const opened = session ?? startSession();
    position[channel] += (audio as Uint8Array).length / AUDIO_BYTES_PER_MS;
    await opened.write({ kind: "audio", channel, pcm: audio as Uint8Array });
    listened(audio as Uint8Array);
  };

  /** Hands waiting input to the adapter one at a time, each write awaited: the back-pressure. */
  const drain = async () => {
    while (waiting.length && (state === "capturing" || state === "ending")) {
      const w = waiting.shift() as Work;
      waitingBytes -= bytesOf(w);
      if (held && waitingBytes < LET_GO_BYTES) {
        held = false;
        socket.resume();
      }
      await handle(w).catch((error: unknown) => log("The adapter refused a frame.", error));
    }
  };

  const enqueue = (w: Work) => {
    waiting.push(w);
    waitingBytes += bytesOf(w);
    if (waitingBytes > MOST_WAITING_BYTES) {
      waiting.length = 0;
      waitingBytes = 0;
      void finish(CLOSE.overloaded, "Too much audio is waiting. Reconnect to go on.");
      return;
    }
    if (waitingBytes > HOLD_BACK_BYTES && !held) {
      held = true;
      socket.pause();
    }
    writing ??= drain().finally(() => {
      writing = null;
    });
  };

  /**
   * Takes no more input, hears and writes what came before, then closes; `settled` where the
   * server ended the capture.
   */
  const finish = async (code: number, reason: string, settled = false) => {
    if (state === "ending" || state === "ended") return;
    state = "ending";
    await writing;
    await endSession();
    await flush(settled);
    if (held) socket.resume();
    state = "ended";
    socket.close(code, reason);
  };

  /**
   * Settles the stream to `next`: told by the server (`settled`), whose commit came first, or by
   * its own write, which found the capture stopped, so it keeps nothing it still holds.
   */
  async function settleTo(next: "paused" | "capturing" | "ended", settled: boolean) {
    if (next === "ended") return finish(CLOSE.done, "Capture stopped.", settled);
    if (next === "paused" && state === "capturing") {
      state = "paused";
      waiting.length = 0;
      waitingBytes = 0;
      if (held) {
        held = false;
        socket.resume();
      }
      await writing;
      await endSession();
      await flush(settled);
    }
    if (next === "capturing" && state === "paused") state = "capturing";
    socket.send({ type: "state", capture_state: state === "ending" ? "ended" : state });
  }

  const parse = (data: Uint8Array, binary: boolean): Work | null => {
    if (port.describe().takes === "audio") {
      const frame = binary ? readFrame(data) : null;
      return frame && { kind: "audio", frame };
    }
    const input = binary ? null : deviceSegment(data);
    return input && { kind: "text", input };
  };

  return {
    receive(data, binary) {
      if (state !== "capturing") return;
      const work = parse(data, binary);
      if (work) enqueue(work);
      else send({ type: "error", message: "That message is not one OfRecord reads." });
    },
    settle: (next) => settleTo(next, true),
    finish,
    flush,
    drop() {
      state = "ended";
      session?.abort();
      pending.length = 0;
      waiting.length = 0;
      socket.close(CLOSE.failed, "OfRecord stopped.");
    },
  };
}
