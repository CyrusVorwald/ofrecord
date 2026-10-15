import { readWebVtt, type TranscriptionPort } from "@ofrecord/ports";
import { inProcessSession } from "./session.ts";

export interface PlatformTranscriptionOptions {
  /** Whose transcript it reads, named on every segment as its model: `teams`, `upload`. */
  platform: string;
}

/**
 * A transcript fetched from a meeting platform after the meeting, or uploaded, normalised to the
 * port's segments (ADR 0018, section 2): each WebVTT cue a final segment, its voice tag the
 * speaker's name as the platform gave it (`platform`), with no channel. A file that is not WebVTT,
 * or has a malformed cue, is refused whole.
 */
export function platformTranscription(options: PlatformTranscriptionOptions): TranscriptionPort {
  const model = { name: options.platform, version: "webvtt" };
  const description = { adapter: "platform", model, takes: "transcript" } as const;
  return {
    describe: () => description,
    open() {
      return inProcessSession("transcript", (input, push) => {
        if (input.kind !== "transcript") return;
        for (const cue of readWebVtt(input.body))
          push({
            kind: "final",
            segment: {
              startsMs: cue.startsMs,
              endsMs: cue.endsMs,
              text: cue.text,
              channel: null,
              speakerLabel: cue.voice,
              speakerSource: "platform",
              model,
            },
          });
      });
    },
  };
}
