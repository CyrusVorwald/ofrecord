/**
 * Capture audio as the capture socket takes it (docs/api-surface.md, Workspace and meetings): 16 kHz
 * 16-bit little-endian mono PCM, each frame a channel byte (0 the person's microphone, 1 the rest of
 * the meeting), its place in the capture as a 32-bit big-endian count of milliseconds, and at most
 * 64,000 bytes of samples. Pure, so it is tested without a browser.
 */
export const CAPTURE_RATE = 16_000;
export const FRAME_HEADER_BYTES = 5;
/** Two seconds of samples, the most one frame holds. */
export const FRAME_MAX_SAMPLES = 32_000;
export type Channel = 0 | 1;

/**
 * A resampler from `fromRate` to 16 kHz for one stream of chunks: each output sample is the mean of
 * the input samples its window covers (a box filter, enough for speech), the fraction of a window
 * a chunk ends in carried to the next, so chunk boundaries add no clicks or drift.
 */
export function resampler(fromRate: number): (chunk: Float32Array) => Int16Array {
  const step = fromRate / CAPTURE_RATE;
  let carry: number[] = [];
  let at = 0; // where the next output window starts, in input samples from carry[0]
  return (chunk) => {
    const input = carry.length ? Float32Array.from([...carry, ...chunk]) : chunk;
    const out: number[] = [];
    while (at + step <= input.length) {
      const from = Math.floor(at);
      const to = Math.max(from + 1, Math.floor(at + step));
      let sum = 0;
      for (let i = from; i < to; i++) sum += input[i] ?? 0;
      out.push(toInt16(sum / (to - from)));
      at += step;
    }
    const keep = Math.floor(at);
    carry = Array.from(input.subarray(keep));
    at -= keep;
    return Int16Array.from(out);
  };
}

const toInt16 = (v: number) => Math.round(Math.max(-1, Math.min(1, v)) * (v < 0 ? 0x8000 : 0x7fff));

/** One frame for the socket, its samples little-endian whatever the machine. */
export function captureFrame(
  channel: Channel,
  offsetMs: number,
  pcm: Int16Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FRAME_HEADER_BYTES + pcm.length * 2);
  const view = new DataView(out.buffer);
  out[0] = channel;
  view.setUint32(1, Math.max(0, Math.floor(offsetMs)));
  pcm.forEach((sample, i) => view.setInt16(FRAME_HEADER_BYTES + i * 2, sample, true));
  return out;
}

/** Milliseconds of audio in `samples` at 16 kHz. */
export const msOf = (samples: number) => (samples * 1000) / CAPTURE_RATE;

/**
 * What a capture holds in memory for a dropped connection (DECISIONS.md, ADR 0018 group: 120
 * seconds, never on disk): each channel's frames by their place, trimmed as the server says what it
 * saved, and replayed from where the server says its transcript ends.
 */
export class ReplayBuffer {
  private readonly frames: { channel: Channel; offsetMs: number; pcm: Int16Array }[] = [];
  private readonly keepMs: number;
  constructor(keepMs = 120_000) {
    this.keepMs = keepMs;
  }

  add(channel: Channel, offsetMs: number, pcm: Int16Array): void {
    this.frames.push({ channel, offsetMs, pcm });
    const oldest = offsetMs + msOf(pcm.length) - this.keepMs;
    this.dropBefore({ 0: oldest, 1: oldest });
  }

  /** Forgets what each channel's audio before `through` was: the server saved it. */
  dropBefore(through: Partial<Record<Channel, number>>): void {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const f = this.frames[i];
      if (f && f.offsetMs + msOf(f.pcm.length) <= (through[f.channel] ?? 0))
        this.frames.splice(i, 1);
    }
  }

  /** The frames the server has not heard, from each channel's place, in the order they came. */
  from(resume: Partial<Record<Channel, number>>): Uint8Array<ArrayBuffer>[] {
    return this.frames
      .filter((f) => f.offsetMs + msOf(f.pcm.length) > (resume[f.channel] ?? 0))
      .map((f) => captureFrame(f.channel, f.offsetMs, f.pcm));
  }

  /** Milliseconds held, both channels together. */
  heldMs(): number {
    return this.frames.reduce((ms, f) => ms + msOf(f.pcm.length), 0);
  }
}
