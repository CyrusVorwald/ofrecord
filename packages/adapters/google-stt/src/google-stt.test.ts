import { createServer, type Http2Server, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import {
  AUDIO_BYTES_PER_MS,
  type TranscriptionEvent,
  type TranscriptionInput,
} from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { handWritten, response } from "./fixtures/replies.ts";
import { googleTranscription } from "./index.ts";
import { resultsOf } from "./messages.ts";
import { decode, embedded, scalar, text } from "./protobuf.ts";

type Behaviour = "answers" | "stalls" | "fails";

interface Call {
  headers: Record<string, string | string[] | undefined>;
  config: Uint8Array | null;
  audioBytes: number;
}

/** Reads the gRPC frames a stream sends. */
function readFrames(onMessage: (m: Uint8Array) => void) {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32BE(1)) {
      const length = buffer.readUInt32BE(1);
      onMessage(new Uint8Array(buffer.subarray(5, 5 + length)));
      buffer = buffer.subarray(5 + length);
    }
  };
}

const grpcFrame = (m: Uint8Array) => {
  const b = Buffer.alloc(5 + m.length);
  b.writeUInt32BE(m.length, 1);
  b.set(m, 5);
  return b;
};

/**
 * Speech-to-Text as the adapter meets it: each second of a stream's audio is heard as an interim
 * and then a final, "second n", ending at that second of the stream. One that stalls never answers
 * or reads; one that fails ends with the gRPC status given, 7 (permission denied) by default.
 */
async function speech(behaviour: Behaviour = "answers", grpcStatus = "7") {
  const calls: Call[] = [];
  const server: Http2Server = createServer();
  const sessions = new Set<import("node:http2").ServerHttp2Session>();
  server.on("session", (s) => {
    sessions.add(s);
    s.on("close", () => sessions.delete(s));
  });
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    const call: Call = { headers, config: null, audioBytes: 0 };
    calls.push(call);
    if (behaviour === "stalls") {
      stream.pause();
      return;
    }
    stream.respond(
      { ":status": 200, "content-type": "application/grpc" },
      { waitForTrailers: true },
    );
    if (behaviour === "fails") {
      stream.on("wantTrailers", () =>
        stream.sendTrailers({ "grpc-status": grpcStatus, "grpc-message": "secret detail" }),
      );
      stream.end();
      return;
    }
    let heard = 0;
    stream.on(
      "data",
      readFrames((m) => {
        const fields = decode(m);
        const config = embedded(fields, 6)[0];
        if (config) {
          call.config = m;
          return;
        }
        call.audioBytes += (embedded(fields, 5)[0] as Uint8Array).length;
        while ((heard + 1) * 1000 <= call.audioBytes / AUDIO_BYTES_PER_MS) {
          heard += 1;
          stream.write(grpcFrame(response(`second ${heard}`, false, heard * 1000 - 500)));
          stream.write(grpcFrame(response(`second ${heard}`, true, heard * 1000)));
        }
      }),
    );
    stream.on("end", () => {
      stream.on("wantTrailers", () => stream.sendTrailers({ "grpc-status": "0" }));
      stream.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sessions) s.destroy();
        server.close(() => r());
      }),
  };
}

const second = (channel: 0 | 1): TranscriptionInput => ({
  kind: "audio",
  channel,
  pcm: new Uint8Array(1000 * AUDIO_BYTES_PER_MS),
});

const options = (url: string) => ({
  project: "ofrecord-saas",
  accessToken: "test-token",
  url,
  drainTimeoutMs: 500,
});

transcriptionContract(
  "google-stt",
  async () => {
    const live = await speech();
    const stalls = await speech("stalls");
    const port = await googleTranscription(options(live.url));
    const stalled = await googleTranscription(options(stalls.url));
    if (!(port && stalled)) throw new Error("No token.");
    return {
      port,
      stalled,
      inputs: [second(0), second(0), second(1)],
      expected: ["second 1", "second 2", "second 1"],
      resume: {
        offsetMs: { 0: 60_000 },
        inputs: [second(0), second(1)],
        expected: ["second 1", "second 1"],
      },
      close: async () => {
        await Promise.all([live.close(), stalls.close()]);
      },
    };
  },
  { resumes: true, stalls: true },
);

async function transcribe(url: string, inputs: TranscriptionInput[], extra = {}) {
  const port = await googleTranscription({ ...options(url), ...extra });
  const session = port?.open({ language: "en-US" });
  if (!session) throw new Error("No session.");
  const out: TranscriptionEvent[] = [];
  const read = (async () => {
    for await (const e of session.events) out.push(e);
  })();
  read.catch(() => undefined);
  for (const i of inputs) await session.write(i);
  await session.end();
  await read;
  return out;
}

describe("google-stt transcription", () => {
  it("calls StreamingRecognize at the US host's path, as the bearer, naming the inline recognizer", async () => {
    const live = await speech();
    try {
      await transcribe(live.url, [second(0)]);
      const [call] = live.calls;
      expect(call?.headers[":path"]).toBe("/google.cloud.speech.v2.Speech/StreamingRecognize");
      expect(call?.headers["content-type"]).toBe("application/grpc");
      expect(call?.headers.authorization).toBe("Bearer test-token");
      expect(call?.headers["x-goog-request-params"]).toBe(
        `recognizer=${encodeURIComponent("projects/ofrecord-saas/locations/us/recognizers/_")}`,
      );
    } finally {
      await live.close();
    }
  });

  it("configures Chirp 3, LINEAR16 at 16 kHz mono, punctuation, and interim results, in its first message", async () => {
    const live = await speech();
    try {
      await transcribe(live.url, [second(0)]);
      const first = decode(live.calls[0]?.config as Uint8Array);
      expect(text(first, 3)).toBe("projects/ofrecord-saas/locations/us/recognizers/_");
      const streaming = decode(embedded(first, 6)[0] as Uint8Array);
      const config = decode(embedded(streaming, 1)[0] as Uint8Array);
      expect(text(config, 9)).toBe("chirp_3");
      expect(text(config, 10)).toBe("en-US");
      const decoding = decode(embedded(config, 8)[0] as Uint8Array);
      expect([scalar(decoding, 1), scalar(decoding, 2), scalar(decoding, 3)]).toEqual([
        1, 16000, 1,
      ]);
      expect(scalar(decode(embedded(config, 2)[0] as Uint8Array), 4)).toBe(1);
      expect(scalar(decode(embedded(streaming, 2)[0] as Uint8Array), 2)).toBe(1);
    } finally {
      await live.close();
    }
  });

  it("opens one stream per channel, and finals start where the channel's last one ended", async () => {
    const live = await speech();
    try {
      const out = await transcribe(live.url, [second(0), second(1), second(0)]);
      expect(live.calls).toHaveLength(2);
      const finals = out.flatMap((e) => (e.kind === "final" ? [e.segment] : []));
      // Each channel's stream answers on its own, so only each channel's order is fixed.
      const byChannel = finals.map((s) => [s.channel, s.startsMs, s.endsMs]).sort();
      expect(byChannel).toEqual([
        [0, 0, 1000],
        [0, 1000, 2000],
        [1, 0, 1000],
      ]);
      expect(out.some((e) => e.kind === "interim")).toBe(true);
    } finally {
      await live.close();
    }
  });

  it("rolls each stream over before Google's limit, counting times on across streams", async () => {
    const live = await speech();
    try {
      const out = await transcribe(live.url, [second(0), second(0), second(0)], {
        rollOverMs: 2000,
      });
      expect(live.calls).toHaveLength(2);
      const finals = out.flatMap((e) => (e.kind === "final" ? [e.segment] : []));
      expect(finals.map((s) => [s.text, s.startsMs, s.endsMs])).toEqual([
        ["second 1", 0, 1000],
        ["second 2", 1000, 2000],
        ["second 1", 2000, 3000],
      ]);
    } finally {
      await live.close();
    }
  });

  it.each([
    ["3", "invalid_request"],
    ["5", "invalid_request"],
    ["7", "access_revoked"],
    ["16", "access_revoked"],
    ["8", "rate_limited"],
    ["4", "timeout"],
    ["14", "provider_error"],
    ["13", "provider_error"],
  ])(
    "answers gRPC status %s as %s, naming neither the token nor Google's message",
    async (status, code) => {
      const fails = await speech("fails", status);
      try {
        const error = await transcribe(fails.url, [second(0)]).catch((e) => e);
        expect(error.code).toBe(code);
        expect(error.message).not.toMatch(/secret detail|test-token/);
      } finally {
        await fails.close();
      }
    },
  );

  it("reads a response written by hand, and refuses one whose field runs past its bytes", () => {
    expect(resultsOf(handWritten)).toEqual([{ transcript: "Hello.", isFinal: true, endMs: 1500 }]);
    expect(() => resultsOf(handWritten.subarray(0, 20))).toThrow();
  });

  it("is absent, logged, when no token can be had at startup", async () => {
    const lines: string[] = [];
    const port = await googleTranscription({
      project: "p",
      metadataUrl: "http://127.0.0.1:9",
      log: (l) => lines.push(l),
    });
    expect(port).toBeNull();
    expect(lines[0]).toMatch(/^Capture is unavailable until a restart\./);
  });
});
