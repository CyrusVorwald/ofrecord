import {
  AUDIO_BYTES_PER_MS,
  type CaptureChannel,
  type TranscriptionDescription,
  type TranscriptionPort,
} from "@ofrecord/ports";
import { inProcessSession, type Push } from "./session.ts";

/** One line of a scripted transcript: who spoke on which channel, when, and what. */
export interface ScriptedSegment {
  channel: CaptureChannel;
  startsMs: number;
  endsMs: number;
  text: string;
}

export interface FixtureTranscriptionOptions {
  /** The script, each channel's lines in time order and none overlapping another on its channel. */
  script: ScriptedSegment[];
}

const description: TranscriptionDescription = {
  adapter: "fixture",
  model: { name: "fixture", version: "1" },
  takes: "audio",
};

/** The first words of `text`, as many as `share` of its length. */
const wordsOf = (text: string, share: number) => {
  const words = text.split(" ");
  return words.slice(0, Math.max(1, Math.floor(words.length * share))).join(" ");
};

/**
 * A scripted transcript for development, tests, and the demo meeting (ADR 0009, section 4). It hears
 * nothing: each channel's audio only moves that channel's clock, and a line is heard once the clock
 * passes its end, its first words heard as interim text while the clock is inside it. So the same
 * audio always yields the same segments, and a replay from an offset yields the lines after it.
 */
export function fixtureTranscription(options: FixtureTranscriptionOptions): TranscriptionPort {
  return {
    describe: () => description,
    open({ offsetMs = {} }) {
      const bytes: Record<CaptureChannel, number> = { 0: 0, 1: 0 };
      const offset = (c: CaptureChannel) => offsetMs[c] ?? 0;
      const pending = options.script.filter((s) => s.startsMs >= offset(s.channel));
      const hear = (channel: CaptureChannel, push: Push) => {
        const at = offset(channel) + Math.floor(bytes[channel] / AUDIO_BYTES_PER_MS);
        while (pending.length) {
          const next = pending.findIndex((s) => s.channel === channel);
          const line = pending[next];
          if (!line || line.startsMs >= at) return;
          if (line.endsMs > at) {
            const share = (at - line.startsMs) / (line.endsMs - line.startsMs);
            push({ kind: "interim", channel, text: wordsOf(line.text, share) });
            return;
          }
          pending.splice(next, 1);
          const { startsMs, endsMs, text } = line;
          push({
            kind: "final",
            segment: {
              startsMs,
              endsMs,
              text,
              channel,
              speakerLabel: null,
              speakerSource: "channel",
              model: description.model,
            },
          });
        }
      };
      return inProcessSession("audio", (input, push) => {
        if (input.kind !== "audio") return;
        bytes[input.channel] += input.pcm.length;
        hear(input.channel, push);
      });
    },
  };
}
