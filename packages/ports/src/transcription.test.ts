import { describe, expect, it } from "vitest";
import { type DeviceSegment, transcriptionInputProblems } from "./transcription.ts";

const segment = (channel: unknown): DeviceSegment =>
  ({ channel, startsMs: 0, endsMs: 1000, text: "Hello." }) as DeviceSegment;
const problems = (channel: unknown) =>
  transcriptionInputProblems("text", { kind: "text", segment: segment(channel) });

describe("transcriptionInputProblems", () => {
  it("takes a device's segment on channel 0 or 1, and names a bad channel once", () => {
    expect(problems(0)).toEqual([]);
    expect(problems(1)).toEqual([]);
    expect(problems(5)).toEqual(["The segment's channel is not 0, 1, or none."]);
    expect(problems(null)).toEqual(["The channel is not 0 or 1."]);
  });

  it("refuses input of another kind than the adapter takes", () => {
    expect(transcriptionInputProblems("audio", { kind: "text", segment: segment(0) })).toEqual([
      "This adapter takes audio, not text.",
    ]);
  });
});
