import { createServer, type Http2Server, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import {
  AUDIO_BYTES_PER_MS,
  type TranscriptionEvent,
  type TranscriptionInput,
} from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { describe, expect, it, vi } from "vitest";
import { handWritten, response } from "./fixtures/replies.ts";
import { googleTranscription } from "./index.ts";
import { resultsOf } from "./messages.ts";
import { decode, embedded, scalar, text } from "./protobuf.ts";

/**
 * `lags` finalizes each second only once the next arrives, and the last one 150 ms after the stream
 * is half-closed, as Google finalizes the old stream's tail after a roll-over; `silent` reads the
 * audio and finalizes nothing; `goaway` answers as `answers` and sends a GOAWAY once its first
 * stream ends, as Google does to move a client to a new connection.
 */
type Behaviour = "answers" | "stalls" | "fails" | "lags" | "silent" | "goaway" | "slow";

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
    // A slow reader: it stops and starts reading every 20 ms, so writes wait for it to drain.
    if (behaviour === "slow") {
      const turns = setInterval(() => (stream.isPaused() ? stream.resume() : stream.pause()), 20);
      stream.on("close", () => clearInterval(turns));
    }
    let heard = 0;
    const final = (n: number) => stream.write(grpcFrame(response(`second ${n}`, true, n * 1000)));
    /** Second `n` heard: an interim, and its final, or the one before's when it lags. */
    const answer = (n: number) => {
      if (behaviour === "silent") return;
      stream.write(grpcFrame(response(`second ${n}`, false, n * 1000 - 500)));
      if (behaviour !== "lags") final(n);
      else if (n > 1) final(n - 1);
    };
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
          answer(heard);
        }
      }),
    );
    stream.on("end", () => {
      stream.on("wantTrailers", () => {
        stream.sendTrailers({ "grpc-status": "0" });
        if (behaviour === "goaway") stream.session?.goaway();
      });
      if (behaviour !== "lags") return void stream.end();
      setTimeout(() => {
        if (heard) final(heard);
        stream.end();
      }, 150);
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

/**
 * Each input written in turn, and the session's events. With `finals`, a write waits first until
 * that many finals are in, as live audio arrives a second at a time while Google answers.
 */
async function transcribe(
  url: string,
  inputs: TranscriptionInput[],
  extra = {},
  finals?: (i: number) => number,
) {
  const port = await googleTranscription({ ...options(url), ...extra });
  const session = port.open({ language: "en-US" });
  const out: TranscriptionEvent[] = [];
  const read = (async () => {
    for await (const e of session.events) out.push(e);
  })();
  read.catch(() => undefined);
  for (const [i, input] of inputs.entries()) {
    const wanted = finals?.(i) ?? 0;
    await vi.waitFor(() => expect(out.filter((e) => e.kind === "final").length).toBe(wanted));
    await session.write(input);
  }
  await session.end();
  await read;
  return out;
}

const spans = (out: TranscriptionEvent[]) =>
  out
    .flatMap((e) => (e.kind === "final" ? [[e.segment.startsMs, e.segment.endsMs]] : []))
    .sort((a, b) => (a[0] as number) - (b[0] as number));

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

  it("rolls a stream over at its first final past the mark, counting times on across streams", async () => {
    const live = await speech();
    try {
      const out = await transcribe(
        live.url,
        [second(0), second(0), second(0)],
        { rollOverMs: 2000 },
        (i) => i,
      );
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

  it("ends a stream that heard no final within its grace after the mark, before Google's limit", async () => {
    const silent = await speech("silent");
    try {
      await transcribe(
        silent.url,
        Array.from({ length: 53 }, () => second(0)),
        {
          rollOverMs: 2000,
        },
      );
      // 2 s and its 50 s of grace, then a new stream.
      expect(silent.calls.map((c) => c.audioBytes / AUDIO_BYTES_PER_MS)).toEqual([52_000, 1000]);
    } finally {
      await silent.close();
    }
  });

  it("keeps each stream's own clock, so a final the old stream sends late moves no other's", async () => {
    const lags = await speech("lags");
    try {
      const inputs = [second(0), second(0), second(0), second(0)];
      const out = await transcribe(
        lags.url,
        inputs,
        { rollOverMs: 2000 },
        (i) => [0, 0, 1, 1][i] ?? 0,
      );
      expect(lags.calls).toHaveLength(2);
      expect(spans(out)).toEqual([
        [0, 1000],
        [1000, 2000],
        [2000, 3000],
        [3000, 4000],
      ]);
    } finally {
      await lags.close();
    }
  });

  it("leaves no listeners behind on a stream that made it wait to drain", async () => {
    // Runtime audit R2-8: each wait left its "finish" and "close" listeners until the stream ended.
    const slow = await speech("slow");
    const warnings: string[] = [];
    const warned = (w: Error) => warnings.push(w.name);
    process.on("warning", warned);
    try {
      const frame: TranscriptionInput = {
        kind: "audio",
        channel: 0,
        pcm: new Uint8Array(100 * AUDIO_BYTES_PER_MS),
      };
      const port = await googleTranscription({ ...options(slow.url), drainTimeoutMs: 5000 });
      const session = port?.open({ language: "en-US" });
      if (!session) throw new Error("No session.");
      const read = (async () => {
        for await (const _ of session.events);
      })();
      for (let i = 0; i < 2000; i++) await session.write(frame);
      await session.end();
      await read;
      // Warnings are emitted on the next tick.
      await new Promise((r) => setImmediate(r));
      expect(warnings.filter((w) => w === "MaxListenersExceededWarning")).toEqual([]);
    } finally {
      process.off("warning", warned);
      await slow.close();
    }
  });

  it("opens a new connection after Google's GOAWAY, never failing the capture on the old one", async () => {
    const goaway = await speech("goaway");
    try {
      const out = await transcribe(
        goaway.url,
        [second(0), second(0), second(0)],
        { rollOverMs: 1000 },
        (i) => i,
      );
      expect(goaway.calls).toHaveLength(3);
      expect(spans(out)).toEqual([
        [0, 1000],
        [1000, 2000],
        [2000, 3000],
      ]);
    } finally {
      await goaway.close();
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

  it("builds when no token comes at startup, logged, and refuses the first write until one does (C-5)", async () => {
    const lines: string[] = [];
    const port = await googleTranscription({
      project: "p",
      metadataUrl: "http://127.0.0.1:9",
      log: (l) => lines.push(l),
    });
    expect(lines).toEqual([
      "No token yet for capture: each session asks for one until it comes. The metadata server could not be reached.",
    ]);
    const session = port.open({ language: "en-US" });
    const error = await session.write(second(0)).catch((e) => e);
    expect([error.code, error.message]).toEqual([
      "provider_error",
      "The metadata server could not be reached.",
    ]);
    session.abort();
  });
});
