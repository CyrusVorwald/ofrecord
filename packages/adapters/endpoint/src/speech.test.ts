import type { AddressInfo } from "node:net";
import { AUDIO_BYTES_PER_MS, type TranscriptionInput } from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { endpointTranscription } from "./speech.ts";

type Behaviour = "answers" | "stalls" | "refuses";

/**
 * A speech endpoint speaking the protocol: each audio frame is heard as one final, "frame n on
 * channel c", timed from the start of that channel's audio on the connection. One that stalls never
 * says it is ready; one that refuses answers `error`.
 */
async function endpoint(behaviour: Behaviour = "answers") {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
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
    const model = { name: "agency-asr", version: "3.1" };
    const answers: Record<string, (m: Record<string, unknown>) => void> = {
      describe: () => send({ type: "description", model }),
      start: (m) => {
        seen.start = m;
        if (behaviour === "answers") send({ type: "ready", model });
        if (behaviour === "refuses") send({ type: "error", message: "secret detail" });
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

transcriptionContract(
  "endpoint",
  async () => {
    const live = await endpoint();
    const stalls = await endpoint("stalls");
    const port = await endpointTranscription({ url: live.url, key: "k", ...fast });
    // A stalled endpoint still describes its model at startup; it never becomes ready to stream.
    const stalled = await endpointTranscription({ url: stalls.url, key: "k", ...fast });
    if (!(port && stalled)) throw new Error("The endpoint did not describe its model.");
    return {
      port,
      stalled,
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
      const port = await endpointTranscription({ url: live.url, key: "speech-key", ...fast });
      const session = port?.open({ language: "en-US", offsetMs: { 0: 1500 } });
      const read = (async () => {
        const out = [];
        for await (const e of session?.events ?? []) out.push(e);
        return out;
      })();
      await session?.write(frame(0, 1000));
      await session?.end();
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
        segment: { startsMs: 1500, endsMs: 2500, model: { name: "agency-asr", version: "3.1" } },
      });
    } finally {
      await live.close();
    }
  });

  it("answers provider_error when the endpoint refuses, naming nothing it sent", async () => {
    const refuses = await endpoint("refuses");
    try {
      const port = await endpointTranscription({ url: refuses.url, key: "k", ...fast });
      const session = port?.open({ language: "en-US" });
      const error = await session?.write(frame(0, 100)).catch((e) => e);
      expect(error.code).toBe("provider_error");
      expect(error.message).not.toContain("secret detail");
    } finally {
      await refuses.close();
    }
  });

  it("is absent, logged, when the endpoint cannot be reached at startup", async () => {
    const lines: string[] = [];
    const port = await endpointTranscription({
      url: "ws://127.0.0.1:9",
      key: "k",
      ...fast,
      log: (l) => lines.push(l),
    });
    expect(port).toBeNull();
    expect(lines[0]).toMatch(/^Capture is unavailable until a restart\./);
  });
});
