import {
  AUDIO_BYTES_PER_MS,
  type CaptureChannel,
  isPortError,
  type TranscriptionEvent,
  type TranscriptionInput,
} from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { deviceTranscription } from "./device.ts";
import { fixtureTranscription, type ScriptedSegment } from "./fixture.ts";
import { platformTranscription } from "./platform.ts";

const script: ScriptedSegment[] = [
  { channel: 0, startsMs: 0, endsMs: 3000, text: "This meeting is transcribed by OfRecord." },
  { channel: 1, startsMs: 3500, endsMs: 6000, text: "Understood, go ahead." },
  { channel: 0, startsMs: 6500, endsMs: 9000, text: "Can you send the second quote?" },
];

/** `ms` of silence on `channel`, in frames of at most a second. */
function audio(channel: CaptureChannel, ms: number): TranscriptionInput[] {
  const out: TranscriptionInput[] = [];
  for (let left = ms; left > 0; left -= 1000)
    out.push({
      kind: "audio",
      channel,
      pcm: new Uint8Array(Math.min(left, 1000) * AUDIO_BYTES_PER_MS),
    });
  return out;
}

/** Ten seconds on each channel, a second at a time, the channels interleaved. */
const both = (ms: number) =>
  audio(0, ms).flatMap((a, i) => [a, audio(1, ms)[i] as TranscriptionInput]);

transcriptionContract(
  "fixture",
  () => ({
    port: fixtureTranscription({ script }),
    inputs: both(10_000),
    expected: script.map((s) => s.text),
    resume: {
      offsetMs: { 0: 3000, 1: 3000 },
      inputs: both(7000),
      expected: script.slice(1).map((s) => s.text),
    },
  }),
  { resumes: true },
);

const device = (channel: CaptureChannel, startsMs: number, text: string): TranscriptionInput => ({
  kind: "text",
  segment: { channel, startsMs, endsMs: startsMs + 1000, text },
});

transcriptionContract(
  "device",
  () => ({
    port: deviceTranscription(),
    inputs: [device(0, 0, "One."), device(1, 500, "Two."), device(0, 2000, "Three.")],
    expected: ["One.", "Two.", "Three."],
    resume: {
      offsetMs: { 0: 1000 },
      inputs: [device(0, 0, "One."), device(1, 500, "Two."), device(0, 2000, "Three.")],
      expected: ["Two.", "Three."],
    },
  }),
  { resumes: true },
);

const vtt = `WEBVTT

1a2b/10-0
00:00:01.200 --> 00:00:04.000
<v Rowan Reviewer>Thanks for joining.</v>

NOTE a note is skipped

1a2b/11-0
00:00:04.500 --> 00:00:07.250
<v Ferncliff Finance>The second quote is attached &amp; signed.</v>
`;

transcriptionContract("platform", () => ({
  port: platformTranscription({ platform: "teams" }),
  inputs: [{ kind: "transcript", format: "webvtt", body: vtt }],
  expected: ["Thanks for joining.", "The second quote is attached & signed."],
}));

async function eventsOf(inputs: TranscriptionInput[], port = fixtureTranscription({ script })) {
  const session = port.open({ language: "en-US" });
  const out: TranscriptionEvent[] = [];
  const read = (async () => {
    for await (const e of session.events) out.push(e);
  })();
  for (const i of inputs) await session.write(i);
  await session.end();
  await read;
  return out;
}

describe("fixture transcription", () => {
  it("hears a line's first words as interim text while the channel's clock is inside it", async () => {
    const events = await eventsOf(audio(0, 2000));
    expect(events.every((e) => e.kind === "interim")).toBe(true);
    expect(events.at(-1)).toEqual({
      kind: "interim",
      channel: 0,
      text: "This meeting is transcribed",
    });
  });

  it("moves only the channel the audio came on", async () => {
    const events = await eventsOf(audio(1, 10_000));
    expect(
      events.filter((e) => e.kind === "final").map((e) => e.kind === "final" && e.segment.text),
    ).toEqual(["Understood, go ahead."]);
  });
});

describe("device transcription", () => {
  it("names the device's own model, and refuses a segment outside the port's limits", async () => {
    const model = { name: "parakeet-tdt", version: "0.6b-v2" };
    const [event] = await eventsOf(
      [{ kind: "text", segment: { channel: 0, startsMs: 0, endsMs: 10, text: " Hi. ", model } }],
      deviceTranscription(),
    );
    expect(event).toMatchObject({ kind: "final", segment: { text: "Hi.", model } });
    const session = deviceTranscription().open({ language: "en-US" });
    const bad = { kind: "text", segment: { channel: 2, startsMs: 5, endsMs: 1, text: "" } };
    const error = await session.write(bad as unknown as TranscriptionInput).catch((e) => e);
    expect(isPortError(error) && error.code).toBe("invalid_input");
  });
});

describe("platform transcription", () => {
  it("names each speaker as the platform gave them, with no channel", async () => {
    const events = await eventsOf(
      [{ kind: "transcript", format: "webvtt", body: vtt }],
      platformTranscription({ platform: "teams" }),
    );
    expect(events[0]).toEqual({
      kind: "final",
      segment: {
        startsMs: 1200,
        endsMs: 4000,
        text: "Thanks for joining.",
        channel: null,
        speakerLabel: "Rowan Reviewer",
        speakerSource: "platform",
        model: { name: "teams", version: "webvtt" },
      },
    });
  });

  it("reads cues in the order they were said, whatever their order in the file", async () => {
    const body =
      "WEBVTT\n\n00:00:09.000 --> 00:00:10.000\n<v Ada Approver>Last.</v>\n\n" +
      "00:00:01.000 --> 00:00:02.000\n<v Dana Pike>First.</v>\n\n" +
      "00:00:05.000 --> 00:00:06.000\n<v Rowan Reviewer>Middle.</v>\n";
    const events = await eventsOf(
      [{ kind: "transcript", format: "webvtt", body }],
      platformTranscription({ platform: "upload" }),
    );
    expect(events.map((e) => (e.kind === "final" ? e.segment.text : e.kind))).toEqual([
      "First.",
      "Middle.",
      "Last.",
    ]);
  });

  it("refuses a file that is not WebVTT, or has a malformed cue, whole", async () => {
    for (const body of ["hello", "WEBVTT\n\n00:00:05.000 --> 00:00:01.000\nBackwards."]) {
      const session = platformTranscription({ platform: "upload" }).open({ language: "en-US" });
      const error = await session
        .write({ kind: "transcript", format: "webvtt", body })
        .catch((e) => e);
      expect(isPortError(error) && error.code).toBe("invalid_input");
    }
  });
});
