import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { webVttTranscripts } from "../testing/transcription.ts";
import { transcriptSegments } from "./transcript-file.ts";

const VTT = `WEBVTT

00:00:01.000 --> 00:00:02.500
<v Rowan Reviewer>We need a second quote.</v>

00:00:03.000 --> 00:00:04.000
<v Ana Ruiz>We will send it.</v>
`;

/** The tests' stand-in for the `platform` adapter meets the transcription port's contract. */
transcriptionContract("webVttTranscripts", () => ({
  port: webVttTranscripts("upload"),
  inputs: [{ kind: "transcript", format: "webvtt", body: VTT }],
  expected: ["We need a second quote.", "We will send it."],
}));

describe("transcriptSegments", () => {
  it("reads a whole transcript into its finals, speakers as the file names them", async () => {
    const finals = await transcriptSegments(webVttTranscripts("upload"), VTT);
    expect(finals.map((s) => [s.speakerLabel, s.startsMs, s.model.name])).toEqual([
      ["Rowan Reviewer", 1000, "upload"],
      ["Ana Ruiz", 3000, "upload"],
    ]);
  });

  it("refuses a file that is not WebVTT whole", async () => {
    await expect(transcriptSegments(webVttTranscripts("upload"), "hello")).rejects.toThrow(
      "This is not a WebVTT file.",
    );
  });
});
