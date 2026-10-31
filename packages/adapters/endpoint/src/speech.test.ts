import type { AddressInfo } from "node:net";
import { AUDIO_BYTES_PER_MS, type TranscriptionInput } from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { endpointTranscription } from "./speech.ts";

type Behaviour = "answers" | "stalls" | "refuses" | "other-model" | "early-final";

/** The model the fake runs, which the profile pins. */
const model = { name: "agency-asr", version: "3.1" };

/**
 * A speech endpoint speaking the protocol: each audio frame is heard as one final, "frame n on
 * channel c", timed from the start of that channel's audio on the connection. One that stalls never
 * says it is ready; one that refuses answers `error`; an early one sends a final before `ready`.
 */
async function endpoint(behaviour: Behaviour = "answers", port = 0) {
  const server = new WebSocketServer({ port, host: "127.0.0.1" });
  const seen: { authorization?: string | undefined; start?: unknown } = {};
  server.on("connection", (socket: WebSocket, request) => {
    seen.authorization = request.headers.authorization;
    const clock = [0, 0];
    let frames = 0;
    const send = (m: unknown) => socket.send(JSON.stringify(m));
    const hear = (bytes: Buffer) => {
      const channel = bytes[0] as 0 | 1;
      const ms = (bytes.length - 1) / AUDIO_BYTES_PER_MS;
      const start = clock[channel] as number;
      clock[channel] = start + ms;
      frames += 1;
      send({ type: "interim", channel, text: "frame" });
      send({
        type: "final",
        channel,
        start_ms: start,
        end_ms: start + ms,
        text: `frame ${frames} on ${channel}`,
      });
    };
    const answers: Record<string, (m: Record<string, unknown>) => void> = {
      start: (m) => {
        seen.start = m;
        if (behaviour === "answers") send({ type: "ready", model });
        if (behaviour === "other-model")
          send({ type: "ready", model: { ...model, version: "4.0" } });
        if (behaviour === "refuses") send({ type: "error", message: "secret detail" });
        if (behaviour === "early-final") {
          send({ type: "final", channel: 0, start_ms: 0, end_ms: 100, text: "unverified" });
          send({ type: "ready", model });
        }
      },
      end: () => {
        send({ type: "done" });
        socket.close();
      },
    };
    socket.on("message", (data, binary) => {
      if (binary) return hear(data as Buffer);
      const m = JSON.parse(String(data));
      answers[m.type]?.(m);
    });
  });
  await new Promise((r) => server.once("listening", r));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const frame = (channel: 0 | 1, ms: number): TranscriptionInput => ({
  kind: "audio",
  channel,
  pcm: new Uint8Array(ms * AUDIO_BYTES_PER_MS),
});

const fast = { readyTimeoutMs: 500, drainTimeoutMs: 500 };
const build = (url: string, more: { key?: string; log?: (l: string) => void } = {}) =>
  endpointTranscription({ url, key: "k", model, ...fast, ...more });

transcriptionContract(
  "endpoint",
  async () => {
    const live = await endpoint();
    const stalls = await endpoint("stalls");
    return {
      port: build(live.url),
      // A stalled endpoint never becomes ready to stream.
      stalled: build(stalls.url),
      inputs: [frame(0, 1000), frame(1, 500), frame(0, 1000)],
      expected: ["frame 1 on 0", "frame 2 on 1", "frame 3 on 0"],
      resume: {
        offsetMs: { 0: 4000, 1: 2000 },
        inputs: [frame(0, 1000), frame(1, 1000)],
        expected: ["frame 1 on 0", "frame 2 on 1"],
      },
      close: async () => {
        await live.close();
        await stalls.close();
      },
    };
  },
  { resumes: true, stalls: true },
);

describe("endpoint transcription", () => {
  it("connects with the bearer key and starts with the language, the format, and the offsets", async () => {
    const live = await endpoint();
    try {
      const session = build(live.url, { key: "speech-key" }).open({
        language: "en-US",
        offsetMs: { 0: 1500 },
      });
      const read = (async () => {
        const out = [];
        for await (const e of session.events) out.push(e);
        return out;
      })();
      await session.write(frame(0, 1000));
      await session.end();
      const finals = (await read).filter((e) => e.kind === "final");
      expect(live.seen.authorization).toBe("Bearer speech-key");
      expect(live.seen.start).toEqual({
        type: "start",
        language: "en-US",
        encoding: "linear16",
        sample_rate_hertz: 16_000,
        offset_ms: { 0: 1500 },
      });
      expect(finals[0]).toMatchObject({
        segment: { startsMs: 1500, endsMs: 2500, model },
      });
    } finally {
      await live.close();
    }
  });

  it("answers provider_error when the endpoint refuses, naming nothing it sent", async () => {
    const refuses = await endpoint("refuses");
    try {
      const session = build(refuses.url).open({ language: "en-US" });
      const error = await session.write(frame(0, 100)).catch((e) => e);
      expect(error.code).toBe("provider_error");
      expect(error.message).not.toContain("secret detail");
    } finally {
      await refuses.close();
    }
  });

  it("builds while the endpoint is down, refuses a session then, and streams once it is back (C-5)", async () => {
    const probe = await endpoint();
    const url = probe.url;
    await probe.close();
    const port = build(url);
    expect(port.describe()).toEqual({ adapter: "endpoint", model, takes: "audio" });
    const refused = await port
      .open({ language: "en-US" })
      .write(frame(0, 100))
      .catch((e) => e);
    expect([refused.code, refused.message]).toEqual([
      "provider_error",
      "The speech endpoint could not be reached.",
    ]);
    const back = await endpoint("answers", Number(new URL(url).port));
    try {
      const session = port.open({ language: "en-US" });
      const read = (async () => {
        const out = [];
        for await (const e of session.events) out.push(e);
        return out;
      })();
      await session.write(frame(0, 1000));
      await session.end();
      expect((await read).filter((e) => e.kind === "final")).toHaveLength(1);
    } finally {
      await back.close();
    }
  });

  it("refuses a stream ready as a model the profile does not pin, naming both, and logs it (C-5)", async () => {
    const other = await endpoint("other-model");
    try {
      const lines: string[] = [];
      const session = build(other.url, { log: (l) => lines.push(l) }).open({ language: "en-US" });
      const error = await session.write(frame(0, 100)).catch((e) => e);
      const message =
        "The speech endpoint is ready as agency-asr version 4.0, and the profile pins agency-asr version 3.1.";
      expect([error.code, error.message]).toEqual(["provider_error", message]);
      expect(lines).toEqual([message]);
    } finally {
      await other.close();
    }
  });

  it("refuses a transcript sent before ready names the model, and records none of it (C-5)", async () => {
    const early = await endpoint("early-final");
    try {
      const session = build(early.url).open({ language: "en-US" });
      const read = (async () => {
        const out = [];
        try {
          for await (const e of session.events) out.push(e);
        } catch {}
        return out;
      })();
      const error = await session.write(frame(0, 100)).catch((e) => e);
      expect([error.code, error.message]).toEqual([
        "provider_error",
        "The speech endpoint sent a transcript before it named its model.",
      ]);
      expect(await read).toEqual([]);
    } finally {
      await early.close();
    }
  });
});
