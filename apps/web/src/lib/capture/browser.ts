import { type Channel, resampler } from "./frames";

/**
 * The browser's capture sources (ADR 0018, section 3; docs/client-architecture.md, Meetings): the
 * person's microphone through `getUserMedia` as channel 0, and, where the browser shares a tab's
 * sound (`captureSupport`), the meeting's tab through `getDisplayMedia` as channel 1, its video
 * stopped at once. Each is tapped by an AudioWorklet and resampled to 16 kHz; nothing is recorded
 * or kept. The desktop app (slice G) replaces this module behind the same `CaptureSources`.
 */
export interface CaptureSources {
  /** The channels open: 0 alone, or 0 and 1. */
  channels: Channel[];
  /** Stops sending audio to `onAudio` without closing the devices, and starts again. */
  hold(held: boolean): void;
  stop(): void;
}

export interface OpenSources {
  tab: boolean;
  onAudio: (channel: Channel, pcm: Int16Array) => void;
  /** A source ended by itself: the person stopped sharing the tab, or the microphone went. */
  onEnded: (channel: Channel) => void;
}

const WORKLET = "/capture-worklet.js";

/** Why a source could not open, in the product's words. */
export class SourceRefused extends Error {}

async function microphone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
  } catch {
    throw new SourceRefused(
      "OfRecord could not use your microphone. Allow it in the browser's address bar and try again.",
    );
  }
}

/** The meeting's tab, its sound alone; refused when the person shared no sound. */
async function meetingTab(): Promise<MediaStream> {
  let shared: MediaStream;
  try {
    shared = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
      // Chrome's hints: offer tabs first, never OfRecord's own, and no system audio.
      ...({
        preferCurrentTab: false,
        selfBrowserSurface: "exclude",
        systemAudio: "exclude",
      } as object),
    });
  } catch {
    throw new SourceRefused("No tab was shared. Choose the meeting's tab and its audio.");
  }
  for (const track of shared.getVideoTracks()) track.stop();
  if (shared.getAudioTracks().length === 0) {
    for (const track of shared.getTracks()) track.stop();
    throw new SourceRefused(
      "The tab was shared without its sound. Share it again and turn on Also share tab audio.",
    );
  }
  return shared;
}

export async function openSources(o: OpenSources): Promise<CaptureSources> {
  const streams: [Channel, MediaStream][] = [[0, await microphone()]];
  if (o.tab) {
    try {
      streams.push([1, await meetingTab()]);
    } catch (error) {
      for (const [, s] of streams) for (const t of s.getTracks()) t.stop();
      throw error;
    }
  }
  const context = new AudioContext();
  await context.audioWorklet.addModule(WORKLET);
  let held = false;
  // Pulled through a silent gain to the output, so the graph runs; nothing is heard.
  const silent = context.createGain();
  silent.gain.value = 0;
  silent.connect(context.destination);
  for (const [channel, stream] of streams) {
    const toPcm = resampler(context.sampleRate);
    const tap = new AudioWorkletNode(context, "capture-tap");
    tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (!held) o.onAudio(channel, toPcm(event.data));
    };
    context.createMediaStreamSource(stream).connect(tap);
    tap.connect(silent);
    for (const track of stream.getAudioTracks()) track.onended = () => o.onEnded(channel);
  }
  return {
    channels: streams.map(([c]) => c),
    hold: (h) => {
      held = h;
    },
    stop: () => {
      for (const [, s] of streams) for (const t of s.getTracks()) t.stop();
      void context.close();
    },
  };
}
