import {
  AUDIO_BYTES_PER_MS,
  type CaptureChannel,
  type DeviceSegment,
  eventStream,
  PortError,
  readWebVtt,
  refuseInput,
  type TranscriptionEvent,
  type TranscriptionPort,
  transcriptionInputProblems,
} from "@ofrecord/ports";

/**
 * A transcription port for the service's tests: each whole second of a channel's audio is heard as
 * one final, "second N on C", N counted from the start of the capture, so a replay from any offset
 * yields the same segments and a lost or doubled one shows. Half a second in, the second is heard as
 * interim text. `writeDelayMs` makes each write wait, as a provider that is behind does; `opened`
 * counts the sessions, and `written` the bytes taken.
 */
export function scriptedSpeech(
  options: { writeDelayMs?: number; takes?: "audio" | "text"; deaf?: boolean } = {},
) {
  const takes = options.takes ?? "audio";
  /** `deaf`: hears audio and transcribes none of it, as a provider that has stalled does. */
  const stats = { opened: 0, written: 0, deaf: options.deaf ?? false };
  const description = {
    adapter: "fixture",
    model: { name: "scripted", version: "1" },
    takes,
  } as const;
  const port: TranscriptionPort = {
    describe: () => description,
    open({ offsetMs = {} }) {
      stats.opened += 1;
      const events = eventStream<TranscriptionEvent>();
      const at: Record<CaptureChannel, number> = { 0: offsetMs[0] ?? 0, 1: offsetMs[1] ?? 0 };
      let open = true;
      const heard = (channel: CaptureChannel, from: number, to: number) => {
        if (stats.deaf) return;
        for (let s = Math.floor(from / 1000) + 1; s * 1000 <= to; s += 1)
          events.push({
            kind: "final",
            segment: {
              startsMs: (s - 1) * 1000,
              endsMs: s * 1000,
              text: `second ${s} on ${channel}`,
              channel,
              speakerLabel: null,
              speakerSource: "channel",
              model: description.model,
            },
          });
        if (to % 1000 >= 500) events.push({ kind: "interim", channel, text: "second" });
      };
      /** A device's segment, kept unless it comes before where the session resumed. */
      const said = (s: DeviceSegment) => {
        if (s.startsMs < at[s.channel]) return;
        const segment = { ...s, speakerLabel: null, speakerSource: "channel" as const };
        events.push({ kind: "final", segment: { ...segment, model: description.model } });
      };
      return {
        events,
        async write(input) {
          if (!open) throw new PortError("invalid_input", "The session has ended.");
          refuseInput(transcriptionInputProblems(takes, input));
          if (options.writeDelayMs) await new Promise((r) => setTimeout(r, options.writeDelayMs));
          if (input.kind === "text") return said(input.segment);
          if (input.kind !== "audio") return;
          stats.written += input.pcm.length;
          const from = at[input.channel];
          at[input.channel] = from + input.pcm.length / AUDIO_BYTES_PER_MS;
          heard(input.channel, from, at[input.channel]);
        },
        async end() {
          open = false;
          events.close();
        },
        abort() {
          open = false;
          events.drop();
        },
      };
    },
  };
  return { port, stats };
}

/**
 * Fetched and uploaded transcripts for the service's tests, as the `platform` adapter reads them:
 * each WebVTT cue a final segment, its voice tag the speaker as the platform names them; a file that
 * is not WebVTT is refused whole when written.
 */
export function webVttTranscripts(platform: string): TranscriptionPort {
  const model = { name: platform, version: "webvtt" };
  return {
    describe: () => ({ adapter: "platform", model, takes: "transcript" }),
    open() {
      const events = eventStream<TranscriptionEvent>();
      let open = true;
      return {
        events,
        async write(input) {
          if (!open) throw new PortError("invalid_input", "The session has ended.");
          refuseInput(transcriptionInputProblems("transcript", input));
          if (input.kind !== "transcript") return;
          for (const cue of readWebVtt(input.body))
            events.push({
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
        },
        async end() {
          open = false;
          events.close();
        },
        abort() {
          open = false;
          events.drop();
        },
      };
    },
  };
}
