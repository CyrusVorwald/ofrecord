import { describe, expect, it } from "vitest";
import {
  CAPTURE_RATE,
  captureFrame,
  FRAME_HEADER_BYTES,
  msOf,
  ReplayBuffer,
  resampler,
} from "./frames";
import { captureSupport } from "./support";

describe("resampler", () => {
  it("turns 48 kHz into 16 kHz, a third of the samples, the same level", () => {
    const toPcm = resampler(48_000);
    const out = toPcm(new Float32Array(4800).fill(0.5));
    expect(out.length).toBe(1600);
    expect(new Set(out)).toEqual(new Set([Math.round(0.5 * 0x7fff)]));
  });

  it("keeps the count whole across odd chunks of 44.1 kHz, with no drift", () => {
    const toPcm = resampler(44_100);
    let total = 0;
    for (let i = 0; i < 100; i++) total += toPcm(new Float32Array(441 + (i % 7))).length;
    const input = Array.from({ length: 100 }, (_, i) => 441 + (i % 7)).reduce((a, b) => a + b);
    expect(Math.abs(total - (input * CAPTURE_RATE) / 44_100)).toBeLessThanOrEqual(1);
  });

  it("clips what is louder than full scale", () => {
    const out = resampler(16_000)(Float32Array.from([2, -2, 0]));
    expect(Array.from(out)).toEqual([0x7fff, -0x8000, 0]);
  });
});

describe("captureFrame", () => {
  it("writes the channel, the place big-endian, and the samples little-endian", () => {
    const frame = captureFrame(1, 70_000, Int16Array.from([1, -2]));
    expect(frame.length).toBe(FRAME_HEADER_BYTES + 4);
    expect(frame[0]).toBe(1);
    expect(new DataView(frame.buffer).getUint32(1)).toBe(70_000);
    expect(Array.from(frame.subarray(5))).toEqual([1, 0, 0xfe, 0xff]);
  });
});

describe("ReplayBuffer", () => {
  const second = new Int16Array(CAPTURE_RATE);
  it("replays from where the server's transcript ends, and forgets what it saved", () => {
    const buffer = new ReplayBuffer();
    for (let s = 0; s < 5; s++) {
      buffer.add(0, s * 1000, second);
      buffer.add(1, s * 1000, second);
    }
    expect(buffer.from({ 0: 3000, 1: 1000 }).length).toBe(2 + 4);
    buffer.dropBefore({ 0: 4000, 1: 4000 });
    expect(buffer.heldMs()).toBe(2000);
  });

  it("holds at most its window of audio", () => {
    const buffer = new ReplayBuffer(3000);
    for (let s = 0; s < 10; s++) buffer.add(0, s * 1000, second);
    expect(buffer.heldMs()).toBeLessThanOrEqual(3000);
    expect(msOf(CAPTURE_RATE)).toBe(1000);
  });
});

describe("captureSupport", () => {
  const devices = { getUserMedia: () => null, getDisplayMedia: () => null };
  it("offers a tab's audio in Chrome and Edge on a computer alone", () => {
    const chrome = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/141.0 Safari/537.36";
    expect(captureSupport({ userAgent: chrome, mediaDevices: devices })).toEqual({
      microphone: true,
      tabAudio: true,
      limit: null,
    });
    const edge = {
      userAgent: "x",
      userAgentData: { brands: [{ brand: "Chromium" }], mobile: false },
    };
    expect(captureSupport({ ...edge, mediaDevices: devices }).tabAudio).toBe(true);
  });

  it("says plainly that Safari and Firefox capture the microphone only", () => {
    const safari =
      "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15";
    const firefox = "Mozilla/5.0 (Macintosh; rv:141.0) Gecko/20100101 Firefox/141.0";
    for (const userAgent of [safari, firefox]) {
      const s = captureSupport({ userAgent, mediaDevices: devices });
      expect(s.tabAudio).toBe(false);
      expect(s.limit).toContain("captures your microphone only");
    }
    expect(captureSupport({ userAgent: safari }).limit).toBe("This browser cannot capture audio.");
  });
});
