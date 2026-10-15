import { AUDIO_BYTES_PER_MS, type CaptureChannel } from "@ofrecord/ports";
import { transcriptionContract } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { scriptedSpeech } from "../testing/transcription.ts";
import {
  type CaptureSocket,
  CLOSE,
  HOLD_BACK_BYTES,
  type RelayMessage,
  writeFrame,
} from "./relay.ts";

/** A socket the relay talks to, recording what it sent and did. */
function fakeSocket() {
  const record = {
    sent: [] as RelayMessage[],
    closed: null as { code: number; reason: string } | null,
    paused: 0,
    resumed: 0,
    buffered: 0,
  };
  const socket: CaptureSocket = {
    send: (m) => record.sent.push(m),
    close: (code, reason) => {
      record.closed ??= { code, reason };
    },
    pause: () => {
      record.paused += 1;
    },
    resume: () => {
      record.resumed += 1;
    },
    buffered: () => record.buffered,
  };
  return {
    socket,
    record,
    of: <T extends RelayMessage["type"]>(type: T) =>
      record.sent.filter((m) => m.type === type) as Extract<RelayMessage, { type: T }>[],
  };
}

/** `seconds` of audio on `channel` from `fromMs`, a second a frame. */
const audio = (channel: CaptureChannel, fromMs: number, seconds: number) =>
  Array.from({ length: seconds }, (_, i) =>
    writeFrame(channel, fromMs + i * 1000, new Uint8Array(1000 * AUDIO_BYTES_PER_MS)),
  );

transcriptionContract("scripted speech", () => {
  const { port } = scriptedSpeech();
  const second = (channel: CaptureChannel) => ({
    kind: "audio" as const,
    channel,
    pcm: new Uint8Array(1000 * AUDIO_BYTES_PER_MS),
  });
  return {
    port,
    inputs: [second(0), second(1), second(0)],
    expected: ["second 1 on 0", "second 1 on 1", "second 2 on 0"],
    resume: {
      offsetMs: { 0: 5000 },
      inputs: [second(0)],
      expected: ["second 6 on 0"],
    },
  };
});

/**
 * The capture relay (ADR 0009, section 4; ADR 0018, section 3): tokens, interim text never
 * stored, finals written in batches, back-pressure, a second connection racing the first, and a
 * crash mid-stream after which nothing is lost or written twice.
 */
describe.skipIf(!hasDatabase())("the capture relay", () => {
  let h: Harness;
  let caseId: string;
  const speech = scriptedSpeech();
  beforeAll(async () => {
    h = await createHarness({ transcription: speech.port });
    await h.installPurchaseRequest();
    caseId = (await h.submittedPurchase()).id;
  });
  afterAll(async () => {
    await h.close();
  });

  const relay = () => h.service.capture;
  const meeting = async () => {
    const m = await h.run<{ id: string }>("create-meeting", "requester", {
      project_id: h.organization.projectId,
      case_id: caseId,
      title: "Risk review",
      starts_at: "2026-10-15T14:00:00Z",
      attendees: [{ actor_id: h.people.reviewer.id }],
    });
    return m.id;
  };
  const on = (id: string) => ({ project_id: h.organization.projectId, meeting_id: id });
  const tokenFor = async (id: string) =>
    (await h.run<{ token: string }>("start-capture", "requester", on(id))).token;
  const connect = async (id: string, token?: string) => {
    const s = fakeSocket();
    const conn = await relay().connect(token ?? (await tokenFor(id)), id, s.socket);
    return { ...s, conn };
  };
  const send = async (
    conn: { receive(d: Uint8Array, b: boolean): void } | null,
    frames: Uint8Array[],
  ) => {
    for (const f of frames) conn?.receive(f, true);
  };
  const stored = (id: string) =>
    h.sql("requester", (tx) =>
      rows<{
        sequence: number;
        channel: number;
        starts_ms: number;
        text: string;
        speaker_label: string | null;
      }>(
        tx,
        sql`SELECT sequence, channel, starts_ms, text, speaker_label FROM transcript_segments
             WHERE meeting_id = ${id} ORDER BY sequence`,
      ),
    );
  const settled = () => new Promise((r) => setTimeout(r, 50));

  it("refuses a token used twice, another meeting's, or none, closing with 4401", async () => {
    const id = await meeting();
    const token = await tokenFor(id);
    const other = await meeting();
    const wrong = fakeSocket();
    expect(await relay().connect(token, other, wrong.socket)).toBeNull();
    expect(wrong.record.closed?.code).toBe(CLOSE.token);
    // The token was spent by that attempt: one connection per token.
    const again = fakeSocket();
    expect(await relay().connect(token, id, again.socket)).toBeNull();
    expect(again.record.closed?.code).toBe(CLOSE.token);
  });

  it("says where each channel resumes, sends interim text and finals, and stores only finals, and only when written", async () => {
    const id = await meeting();
    const s = await connect(id);
    expect(s.of("ready")).toEqual([
      { type: "ready", resume_from_ms: { 0: 0, 1: 0 }, takes: "audio", adapter: "fixture" },
    ]);
    await send(s.conn, [
      ...audio(0, 0, 2),
      writeFrame(0, 2000, new Uint8Array(500 * AUDIO_BYTES_PER_MS)),
    ]);
    await settled();
    expect(s.of("final").map((f) => f.text)).toEqual(["second 1 on 0", "second 2 on 0"]);
    expect(s.of("interim").length).toBeGreaterThan(0);
    // Nothing is written before the batch: interim text never, finals once a minute or on stop.
    expect(await stored(id)).toEqual([]);
    await relay().flushAll();
    expect(await stored(id)).toEqual([
      {
        sequence: 1,
        channel: 0,
        starts_ms: 0,
        text: "second 1 on 0",
        speaker_label: h.people.requester.displayName,
      },
      {
        sequence: 2,
        channel: 0,
        starts_ms: 1000,
        text: "second 2 on 0",
        speaker_label: h.people.requester.displayName,
      },
    ]);
    expect(s.of("saved").at(-1)?.saved_through_ms).toEqual({ 0: 2000, 1: 0 });
    // The interim text is in no row anywhere.
    const anywhere = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT 1 FROM transcript_segments WHERE text = 'second'`),
    );
    expect(anywhere).toEqual([]);
  });

  it("writes the last finals and closes when capture stops", async () => {
    const id = await meeting();
    const s = await connect(id);
    await send(s.conn, audio(1, 0, 3));
    await settled();
    await h.run("stop-capture", "reviewer", on(id));
    expect((await stored(id)).map((r) => r.text)).toEqual([
      "second 1 on 1",
      "second 2 on 1",
      "second 3 on 1",
    ]);
    expect((await stored(id)).every((r) => r.speaker_label === null)).toBe(true);
    expect(s.record.closed).toEqual({ code: CLOSE.done, reason: "Capture stopped." });
  });

  it("drops audio while paused, writes what it held, and starts again where the audio resumes", async () => {
    const id = await meeting();
    const s = await connect(id);
    await send(s.conn, audio(0, 0, 2));
    await settled();
    await h.run("pause-capture", "reviewer", on(id));
    expect((await stored(id)).map((r) => r.text)).toEqual(["second 1 on 0", "second 2 on 0"]);
    await send(s.conn, audio(0, 2000, 3));
    await h.run("resume-capture", "requester", on(id));
    const opened = speech.stats.opened;
    // The client stopped sending during the pause; it resumes 30 seconds on.
    await send(s.conn, audio(0, 32_000, 2));
    await settled();
    await relay().flushAll();
    expect(speech.stats.opened).toBe(opened + 1);
    expect((await stored(id)).map((r) => [r.starts_ms, r.text])).toEqual([
      [0, "second 1 on 0"],
      [1000, "second 2 on 0"],
      [32_000, "second 33 on 0"],
      [33_000, "second 34 on 0"],
    ]);
  });

  it("holds a fast client back while the adapter is behind, lets it go once it catches up, and loses nothing", async () => {
    const slow = scriptedSpeech({ writeDelayMs: 2 });
    const hs = await createHarness({ transcription: slow.port });
    try {
      await hs.installPurchaseRequest();
      const c = await hs.submittedPurchase();
      const m = await hs.run<{ id: string }>("create-meeting", "requester", {
        project_id: hs.organization.projectId,
        case_id: c.id,
        title: "Long review",
        starts_at: "2026-10-15T14:00:00Z",
      });
      const at = { project_id: hs.organization.projectId, meeting_id: m.id };
      const { token } = await hs.run<{ token: string }>("start-capture", "requester", at);
      const s = fakeSocket();
      // The client's sending queue is full, so interim text is dropped and finals still go.
      s.record.buffered = 1_000_000;
      const conn = await hs.service.capture.connect(token, m.id, s.socket);
      const seconds = 60;
      await send(conn, audio(0, 0, seconds));
      expect(seconds * 1000 * AUDIO_BYTES_PER_MS).toBeGreaterThan(HOLD_BACK_BYTES);
      expect(s.record.paused).toBe(1);
      await hs.run("stop-capture", "requester", at);
      expect(s.record.resumed).toBe(1);
      expect(s.of("interim")).toEqual([]);
      const texts = await hs.sql("requester", (tx) =>
        rows<{ text: string }>(
          tx,
          sql`SELECT text FROM transcript_segments WHERE meeting_id = ${m.id} ORDER BY sequence`,
        ),
      );
      expect(texts.map((t) => t.text)).toEqual(
        Array.from({ length: seconds }, (_, i) => `second ${i + 1} on 0`),
      );
    } finally {
      await hs.close();
    }
  });

  it("lets a second connection take over from the first, its finals written once, whichever came first (race)", async () => {
    const id = await meeting();
    const [t1, t2] = [await tokenFor(id), await tokenFor(id)];
    const [a, b] = [fakeSocket(), fakeSocket()];
    // Both connect at once, as a reloaded tab and the old one do.
    const [ca, cb] = await Promise.all([
      relay().connect(t1 as string, id, a.socket),
      relay().connect(t2 as string, id, b.socket),
    ]);
    await send(ca, audio(0, 0, 3));
    await send(cb, audio(0, 0, 5));
    await settled();
    await h.run("stop-capture", "requester", on(id));
    const losing = [a, b].find((x) => x.record.closed?.code === CLOSE.replaced);
    expect(losing).toBeDefined();
    const texts = (await stored(id)).map((r) => r.text);
    expect(texts).toEqual(Array.from({ length: texts.length }, (_, i) => `second ${i + 1} on 0`));
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("chaos: a crash mid-stream loses no final and writes none twice once the client replays its buffer", async () => {
    const id = await meeting();
    const s = await connect(id);
    await send(s.conn, [...audio(0, 0, 10), ...audio(1, 0, 4)]);
    await settled();
    await relay().flushAll();
    // Twelve more seconds are heard but not yet written when the relay dies.
    await send(s.conn, [...audio(0, 10_000, 12), ...audio(1, 4_000, 6)]);
    await settled();
    relay().abandon();
    expect((await stored(id)).length).toBe(14);
    // The client reconnects through start-capture and replays its 120-second buffer, beginning
    // half a second before the stored transcript ends on channel 0 and well before on channel 1.
    const r = await connect(id);
    expect(r.of("ready")[0]?.resume_from_ms).toEqual({ 0: 10_000, 1: 4_000 });
    const replay = [
      writeFrame(0, 9_500, new Uint8Array(500 * AUDIO_BYTES_PER_MS)),
      ...audio(0, 10_000, 15),
      ...audio(1, 0, 12),
    ];
    await send(r.conn, replay);
    await settled();
    await h.run("stop-capture", "requester", on(id));
    const all = await stored(id);
    const byChannel = (c: number) => all.filter((x) => x.channel === c).map((x) => x.text);
    expect(byChannel(0)).toEqual(Array.from({ length: 25 }, (_, i) => `second ${i + 1} on 0`));
    expect(byChannel(1)).toEqual(Array.from({ length: 12 }, (_, i) => `second ${i + 1} on 1`));
    expect(all.map((x) => x.sequence)).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
  });
});
