import type { TranscriptionDescription, TranscriptionPort } from "@ofrecord/ports";
import { inProcessSession } from "./session.ts";

const description: TranscriptionDescription = {
  adapter: "device",
  model: { name: "device", version: "1" },
  takes: "text",
};

/**
 * Final text a client transcribed on its own device (ADR 0009, section 4): only text leaves the
 * laptop, so it is a boundary's default. Each segment is checked against the port's limits and kept
 * as the device sent it, naming the device's model; one before the offset the session resumed at
 * was already received, and is dropped.
 */
export function deviceTranscription(): TranscriptionPort {
  return {
    describe: () => description,
    open({ offsetMs = {} }) {
      return inProcessSession("text", (input, push) => {
        if (input.kind !== "text") return;
        const s = input.segment;
        if (s.startsMs < (offsetMs[s.channel] ?? 0)) return;
        push({
          kind: "final",
          segment: {
            startsMs: s.startsMs,
            endsMs: s.endsMs,
            text: s.text.trim(),
            channel: s.channel,
            speakerLabel: null,
            speakerSource: "channel",
            model: s.model ? { name: s.model.name, version: s.model.version } : description.model,
          },
        });
      });
    },
  };
}
