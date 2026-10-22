import { PortError } from "./errors.ts";

/**
 * The transcription port (ADR 0009, section 4; ADR 0018, section 3): what a meeting's capture or a
 * platform's transcript is turned into before anything else reads it. A session is written audio
 * frames, final text a device transcribed, or a whole fetched transcript, and yields interim text,
 * which is never stored, and final segments, each with its time, its text, how its speaker is
 * known, and the model that wrote it. No audio is kept: an adapter holds only what it has not yet
 * sent on.
 */
export interface TranscriptionPort {
  /** What the adapter takes and which model writes its segments; read once at startup. */
  describe(): TranscriptionDescription;
  /** One stream, for one capture or one fetched transcript. */
  open(options: OpenTranscription): TranscriptionSession;
}

/** How a segment's speaker is known (ADR 0018, section 5). Never by a voiceprint. */
export const speakerSources = ["channel", "platform", "confirmed"] as const;
export type SpeakerSource = (typeof speakerSources)[number];

/**
 * A capture's channels: 0 is the capturing person's microphone ("you"), 1 is the rest of the
 * meeting ("others"), as the desktop app and a Chrome tab split them.
 */
export type CaptureChannel = 0 | 1;
export const captureChannels: readonly CaptureChannel[] = [0, 1];

/** The audio every capture sends: 16-bit little-endian PCM, one channel per frame, at 16 kHz. */
export const CAPTURE_AUDIO = { encoding: "linear16", sampleRateHertz: 16_000 } as const;
/** Bytes of capture audio in one millisecond: 16 samples of two bytes. */
export const AUDIO_BYTES_PER_MS = (CAPTURE_AUDIO.sampleRateHertz / 1000) * 2;

/** The most text one segment holds, and one input frame of audio. */
export const SEGMENT_MAX_CHARACTERS = 10_000;
export const AUDIO_FRAME_MAX_BYTES = 64_000;
/** The largest transcript file a platform session reads. */
export const TRANSCRIPT_MAX_BYTES = 5_000_000;

export interface TranscriptionDescription {
  /** `fixture`, `device`, `platform`, `google-stt`, or `endpoint`. */
  adapter: string;
  /** The model a segment names unless it names its own, as a device's segments do. */
  model: ModelName;
  /** What a session is written: capture audio, final text from a device, or a whole transcript. */
  takes: "audio" | "text" | "transcript";
}

export interface ModelName {
  name: string;
  version: string;
}

export interface OpenTranscription {
  /** BCP 47, such as `en-US`. */
  language: string;
  /**
   * Where each channel's audio or text resumes, in milliseconds from the start of the capture: a
   * client replaying after a dropped connection starts here, and every time the session answers
   * counts from it. Zero when absent.
   */
  offsetMs?: Partial<Record<CaptureChannel, number>>;
}

/** A final segment a client transcribed on its device, as it sends it. */
export interface DeviceSegment {
  channel: CaptureChannel;
  startsMs: number;
  endsMs: number;
  text: string;
  /** The on-device model, such as Parakeet; the adapter's own when absent. */
  model?: ModelName;
}

export type TranscriptionInput =
  | { kind: "audio"; channel: CaptureChannel; pcm: Uint8Array }
  | { kind: "text"; segment: DeviceSegment }
  | { kind: "transcript"; format: "webvtt"; body: string };

export interface FinalSegment {
  /** Milliseconds from the start of the capture, or of the platform's recording. */
  startsMs: number;
  endsMs: number;
  text: string;
  /** The capture channel it was heard on; null for a platform's transcript. */
  channel: CaptureChannel | null;
  /** The name the platform gives the speaker; null when the channel says who spoke. */
  speakerLabel: string | null;
  speakerSource: SpeakerSource;
  model: ModelName;
}

export type TranscriptionEvent =
  | { kind: "interim"; channel: CaptureChannel | null; text: string }
  | { kind: "final"; segment: FinalSegment };

export interface TranscriptionSession {
  /**
   * Takes one input, and resolves once the adapter can take the next: a caller that awaits each
   * write is held back while the provider is behind (back-pressure). Refuses `invalid_input`, before
   * anything is sent, for an input of a kind the adapter does not take or outside the port's limits,
   * and after `end` or `abort`.
   */
  write(input: TranscriptionInput): Promise<void>;
  /**
   * Interim and final events in the order the adapter heard them. Ends once `end` has drained every
   * final; throws the `PortError` that ended the session (`timeout`, `provider_error`,
   * `rate_limited`, `access_revoked`, or `invalid_request`).
   */
  events: AsyncIterable<TranscriptionEvent>;
  /** No more input: resolves once every final is in `events`, or refuses as the session failed. */
  end(): Promise<void>;
  /** Stops at once: `events` ends, and finals not yet out are dropped. */
  abort(): void;
}

const named = (m: ModelName | undefined) =>
  [m?.name, m?.version].every((s) => typeof s === "string" && s.length > 0 && s.length <= 200);
const instant = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;

/** Why `d` does not describe a transcription adapter; empty when it does. */
export function transcriptionDescriptionProblems(d: TranscriptionDescription): string[] {
  const out = /^[a-z][a-z0-9-]*$/.test(d.adapter) ? [] : ["The adapter is not named."];
  if (!named(d.model)) out.push("The model is not named.");
  if (!["audio", "text", "transcript"].includes(d.takes)) out.push("What it takes is not known.");
  return out;
}

/** Why `s` is not a final segment the port may answer; empty when it is. */
export function segmentProblems(s: FinalSegment): string[] {
  const out: string[] = [];
  if (!(instant(s.startsMs) && instant(s.endsMs) && s.endsMs >= s.startsMs))
    out.push("The segment's times are not whole milliseconds, start before end.");
  if (typeof s.text !== "string" || !s.text.trim()) out.push("The segment has no text.");
  else if (s.text.length > SEGMENT_MAX_CHARACTERS) out.push("The segment's text is too long.");
  if (!(s.channel === null || captureChannels.includes(s.channel)))
    out.push("The segment's channel is not 0, 1, or none.");
  if (!speakerSources.includes(s.speakerSource)) out.push("The speaker source is not known.");
  if (s.speakerLabel !== null && !(typeof s.speakerLabel === "string" && s.speakerLabel.trim()))
    out.push("The speaker label is empty.");
  if (!named(s.model)) out.push("The segment does not name its model.");
  return out;
}

/** Why `input` is not one an adapter that takes `takes` may be written; empty when it is. */
export function transcriptionInputProblems(
  takes: TranscriptionDescription["takes"],
  input: TranscriptionInput,
): string[] {
  const kinds = { audio: "audio", text: "text", transcript: "transcript" } as const;
  if (input?.kind !== kinds[takes]) return [`This adapter takes ${takes}, not ${input?.kind}.`];
  if (input.kind === "audio") return audioProblems(input);
  if (input.kind === "text") return deviceProblems(input.segment);
  if (input.format !== "webvtt") return ["Only WebVTT transcripts are read."];
  if (typeof input.body !== "string") return ["The transcript is not text."];
  if (Buffer.byteLength(input.body) > TRANSCRIPT_MAX_BYTES) return ["The transcript is too large."];
  return [];
}

function audioProblems(input: { channel: CaptureChannel; pcm: Uint8Array }): string[] {
  if (!captureChannels.includes(input.channel)) return ["The channel is not 0 or 1."];
  if (!(input.pcm instanceof Uint8Array) || input.pcm.length % 2)
    return ["Audio must be 16-bit samples."];
  if (input.pcm.length > AUDIO_FRAME_MAX_BYTES) return ["The audio frame is too large."];
  return [];
}

function deviceProblems(s: DeviceSegment): string[] {
  const problems = segmentProblems({
    startsMs: s?.startsMs,
    endsMs: s?.endsMs,
    text: s?.text,
    channel: s?.channel,
    speakerLabel: null,
    speakerSource: "channel",
    model: s?.model ?? { name: "device", version: "1" },
  });
  return s?.channel === 0 || s?.channel === 1
    ? problems
    : ["The channel is not 0 or 1.", ...problems];
}

/** Refuses `invalid_input` naming every problem, before anything is sent. */
export function refuseInput(problems: string[]): void {
  if (problems.length) throw new PortError("invalid_input", problems.join(" "));
}

/** Milliseconds of capture audio in `bytes`. */
export const audioMs = (bytes: number) => Math.floor(bytes / AUDIO_BYTES_PER_MS);

/**
 * An ordered event stream an adapter pushes to and its session's caller reads: `push` queues an
 * event, `close` ends the stream once its queue is read, `fail` ends it with an error after what is
 * queued. Read once.
 */
export function eventStream<T>() {
  const queue: T[] = [];
  let ended = false;
  let failure: unknown;
  let wake: (() => void) | undefined;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  return {
    push(event: T) {
      if (ended) return;
      queue.push(event);
      notify();
    },
    close() {
      ended = true;
      notify();
    },
    fail(error: unknown) {
      if (ended) return;
      failure = error;
      ended = true;
      notify();
    },
    /** Drops what is queued and ends the stream without an error. */
    drop() {
      queue.length = 0;
      failure = undefined;
      ended = true;
      notify();
    },
    get ended() {
      return ended;
    },
    async *[Symbol.asyncIterator](): AsyncGenerator<T> {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (ended) {
          if (failure !== undefined) throw failure;
          return;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

/** A WebVTT time, `HH:MM:SS.mmm` or `MM:SS.mmm`, in milliseconds. */
function vttTime(text: string): number | null {
  const m = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{3})$/.exec(text.trim());
  if (!m) return null;
  const [, h, min, s, ms] = m;
  return ((Number(h ?? 0) * 60 + Number(min)) * 60 + Number(s)) * 1000 + Number(ms);
}

/** One cue of a WebVTT file: its times, its voice (`<v Name>`), and its text without tags. */
export interface VttCue {
  startsMs: number;
  endsMs: number;
  voice: string | null;
  text: string;
}

const TIMING = /^(\S+)\s+-->\s+(\S+)/;
/** The most cues one transcript yields, so a hostile file cannot make the reader work forever. */
export const VTT_MAX_CUES = 50_000;

/**
 * The cues of a WebVTT transcript, as Microsoft Teams, Zoom, and Google Meet write one: a block per
 * cue with an optional id, a timing line, and text whose voice tag names the speaker. A block
 * without a timing line (the header, a NOTE, a STYLE) is skipped; a malformed timing refuses the
 * whole file with `invalid_input`, so a transcript is never read in part. Cues are answered in the
 * order they were said, by start, those starting together in file order, since WebVTT orders them
 * so and an edited file may not (wave 6 fix phase, F14).
 */
export function readWebVtt(body: string): VttCue[] {
  const text = body.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(text))
    throw new PortError("invalid_input", "This is not a WebVTT file.");
  const cues: VttCue[] = [];
  for (const block of text.split(/\n{2,}/).slice(1)) {
    const lines = block.split("\n").filter((l) => l.length);
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const timing = TIMING.exec(lines[at] as string);
    const startsMs = timing && vttTime(timing[1] as string);
    const endsMs = timing && vttTime(timing[2] as string);
    if (startsMs == null || endsMs == null || endsMs < startsMs)
      throw new PortError("invalid_input", "A cue's timing is not WebVTT's.");
    const raw = lines.slice(at + 1).join(" ");
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(raw)?.[1]?.trim() || null;
    const said = raw
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (said) cues.push({ startsMs, endsMs, voice, text: decodeEntities(said) });
    if (cues.length > VTT_MAX_CUES)
      throw new PortError("invalid_input", "The transcript has too many cues.");
  }
  return cues.sort((a, b) => a.startsMs - b.startsMs);
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " ",
  lrm: "",
  rlm: "",
};
const decodeEntities = (s: string) =>
  s.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name: string) => entities[name] ?? "");
