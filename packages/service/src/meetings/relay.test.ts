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
  createCaptureRelay,
  HOLD_BACK_BYTES,
  keyedSerial,
  type RelayMessage,
  writeFrame,
} from "./relay.ts";
import { appendSegments } from "./segments.ts";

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

/** `seconds` of loud audio on `channel` from `fromMs`, a second a frame: a square wave. */
const loud = (channel: CaptureChannel, fromMs: number, seconds: number) =>
  Array.from({ length: seconds }, (_, i) => {
    const pcm = new Uint8Array(1000 * AUDIO_BYTES_PER_MS);
    const view = new DataView(pcm.buffer);
    for (let at = 0; at < pcm.length; at += 2) view.setInt16(at, at % 64 < 32 ? 8000 : -8000, true);
    return writeFrame(channel, fromMs + i * 1000, pcm);
  });

/** `seconds` of audio on `channel` from `fromMs`, a second a frame. */
const audio = (channel: CaptureChannel, fromMs: number, seconds: number) =>
  Array.from({ length: seconds }, (_, i) =>
    writeFrame(channel, fromMs + i * 1000, new Uint8Array(1000 * AUDIO_BYTES_PER_MS)),
  );

transcriptionContract(
  "scripted speech",
  () => {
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
  },
  { resumes: true },
);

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
    await h?.close();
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
  /** The person capturing says the notice, so the others' words may be kept from the start. */
  const noticed = (id: string) =>
    h.run("record-consent", "requester", { ...on(id), kind: "notice_spoken" });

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
    // A connection that carries no token at all is refused the same way.
    const none = fakeSocket();
    expect(await relay().connect("", id, none.socket)).toBeNull();
    expect(none.record.closed?.code).toBe(CLOSE.token);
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
    await expect.poll(() => s.of("final").length).toBe(2);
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
    await noticed(id);
    await send(s.conn, audio(1, 0, 3));
    await h.run("stop-capture", "reviewer", on(id));
    expect((await stored(id)).map((r) => r.text)).toEqual([
      "second 1 on 1",
      "second 2 on 1",
      "second 3 on 1",
    ]);
    expect((await stored(id)).every((r) => r.speaker_label === null)).toBe(true);
    expect(s.record.closed).toEqual({ code: CLOSE.done, reason: "Capture stopped." });
  });

  it("keeps no one else's words heard before the notice, only the capturer's own", async () => {
    const id = await meeting();
    const s = await connect(id);
    await send(s.conn, [...audio(0, 0, 2), ...audio(1, 0, 2)]);
    await expect.poll(() => s.of("final").filter((f) => f.channel === 0).length).toBe(2);
    await relay().flushAll();
    // Still starting: the others' channel is dropped, the person capturing's own is kept.
    expect((await stored(id)).map((r) => r.text)).toEqual(["second 1 on 0", "second 2 on 0"]);
    await noticed(id);
    await send(s.conn, audio(1, 2000, 1));
    await h.run("stop-capture", "requester", on(id));
    expect((await stored(id)).map((r) => r.text)).toEqual([
      "second 1 on 0",
      "second 2 on 0",
      "second 3 on 1",
    ]);
  });

  it("stops a running capture when the organization turns capture off, and takes none up again", async () => {
    const id = await meeting();
    const s = await connect(id);
    await noticed(id);
    await h.run("update-organization-settings", "admin", { meetings: { capture: "off" } });
    try {
      const shown = await h.run<{ capture_state: string }>("get-meeting", "requester", on(id));
      expect(shown.capture_state).toBe("paused");
      await expect.poll(() => s.of("state").at(-1)?.capture_state).toBe("paused");
      // Audio still sent after it was turned off is never kept.
      await send(s.conn, audio(0, 0, 2));
      await relay().flushAll();
      expect(await stored(id)).toEqual([]);
    } finally {
      await h.run("update-organization-settings", "admin", { meetings: { capture: null } });
    }
  });

  it("drops audio while paused, writes what it held, and starts again where the audio resumes", async () => {
    const id = await meeting();
    const s = await connect(id);
    await send(s.conn, audio(0, 0, 2));
    await expect.poll(() => s.of("final").length).toBe(2);
    await h.run("pause-capture", "reviewer", on(id));
    expect((await stored(id)).map((r) => r.text)).toEqual(["second 1 on 0", "second 2 on 0"]);
    await send(s.conn, audio(0, 2000, 3));
    await h.run("resume-capture", "requester", on(id));
    const opened = speech.stats.opened;
    // The client stopped sending during the pause; it resumes 30 seconds on.
    const heard = s.of("final").length;
    await send(s.conn, audio(0, 32_000, 2));
    await expect.poll(() => s.of("final").length).toBe(heard + 2);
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
    await noticed(id);
    await send(s.conn, [...audio(0, 0, 10), ...audio(1, 0, 4)]);
    await expect.poll(() => s.of("final").length).toBe(14);
    await relay().flushAll();
    // Twelve more seconds are heard but not yet written when the relay dies.
    await send(s.conn, [...audio(0, 10_000, 12), ...audio(1, 4_000, 6)]);
    await expect.poll(() => s.of("final").length).toBe(32);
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
    await h.run("stop-capture", "requester", on(id));
    const all = await stored(id);
    const byChannel = (c: number) => all.filter((x) => x.channel === c).map((x) => x.text);
    expect(byChannel(0)).toEqual(Array.from({ length: 25 }, (_, i) => `second ${i + 1} on 0`));
    expect(byChannel(1)).toEqual(Array.from({ length: 12 }, (_, i) => `second ${i + 1} on 1`));
    expect(all.map((x) => x.sequence)).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
  });

  it("marks a capture degraded once audible audio passes 30 seconds with nothing transcribed, tells the capturer, loses nothing, and clears when transcripts come back", async () => {
    const deaf = scriptedSpeech({ deaf: true });
    const hd = await createHarness({ transcription: deaf.port });
    try {
      await hd.installPurchaseRequest();
      const c = await hd.submittedPurchase();
      const m = await hd.run<{ id: string }>("create-meeting", "requester", {
        project_id: hd.organization.projectId,
        case_id: c.id,
        title: "Quiet provider",
        starts_at: "2026-10-15T14:00:00Z",
      });
      const at = { project_id: hd.organization.projectId, meeting_id: m.id };
      const { token } = await hd.run<{ token: string }>("start-capture", "requester", at);
      const s = fakeSocket();
      const conn = await hd.service.capture.connect(token, m.id, s.socket);
      // A minute of silence is a quiet room, not a fault.
      await send(conn, audio(0, 0, 60));
      await expect.poll(() => deaf.stats.written).toBe(60 * 1000 * AUDIO_BYTES_PER_MS);
      expect(s.of("degraded")).toEqual([]);
      // Thirty-one seconds of speech with nothing transcribed is.
      await send(conn, loud(0, 60_000, 31));
      await expect.poll(() => s.of("degraded").length, { timeout: 10_000 }).toBe(1);
      expect(s.of("degraded")).toEqual([
        { type: "degraded", message: "Audio is arriving but nothing is being transcribed." },
      ]);
      // The mark is written beside the stream, so the test waits for it.
      const since = async () =>
        (await hd.run<{ capture_degraded_since: string | null }>("get-meeting", "requester", at))
          .capture_degraded_since;
      await expect.poll(since, { timeout: 10_000 }).not.toBeNull();
      expect(await hd.auditDetails("meeting.capture_degraded", m.id)).toHaveLength(1);
      // Every frame still reached the adapter, so nothing was dropped while it was degraded.
      await expect
        .poll(() => deaf.stats.written, { timeout: 10_000 })
        .toBe(91 * 1000 * AUDIO_BYTES_PER_MS);
      expect(deaf.stats.written).toBe(91 * 1000 * AUDIO_BYTES_PER_MS);
      deaf.stats.deaf = false;
      await send(conn, loud(0, 91_000, 2));
      await expect
        .poll(() => s.of("recovered"), { timeout: 10_000 })
        .toEqual([{ type: "recovered" }]);
      await expect.poll(since, { timeout: 10_000 }).toBeNull();
      expect(await hd.auditDetails("meeting.capture_recovered", m.id)).toHaveLength(1);
      await hd.run("stop-capture", "requester", at);
    } finally {
      await hd.close();
    }
  });

  it("stores an excluded speaker's segments only as gap markers, and keeps everyone else's", async () => {
    const id = await meeting();
    const s = await connect(id);
    const shown = await h.run<{ attendees: { id: string; actor_id: string | null }[] }>(
      "get-meeting",
      "requester",
      on(id),
    );
    const capturer = shown.attendees.find((a) => a.actor_id === h.people.requester.id);
    await noticed(id);
    // The person capturing asks to be left out: their own channel becomes gaps; the others' stays.
    await h.run("record-consent", "requester", {
      ...on(id),
      kind: "speaker_excluded",
      attendee_id: capturer?.id,
    });
    await send(s.conn, [...audio(0, 0, 2), ...audio(1, 0, 2)]);
    await h.run("stop-capture", "requester", on(id));
    const listed = await h.run<{
      items: {
        channel: number;
        text: string;
        speaker_label: string | null;
        speaker_actor_id: string | null;
        excluded: boolean;
      }[];
    }>("list-transcript-segments", "reviewer", on(id));
    expect(
      listed.items.map((i) => [i.channel, i.text, i.excluded, i.speaker_label, i.speaker_actor_id]),
    ).toEqual([
      [0, "", true, null, null],
      [0, "", true, null, null],
      [1, "second 1 on 1", false, null, null],
      [1, "second 2 on 1", false, null, null],
    ]);
    const said = await h.sql("system", (tx) =>
      rows(
        tx,
        sql`SELECT 1 FROM transcript_segments WHERE meeting_id = ${id} AND text LIKE '% on 0'`,
      ),
    );
    expect(said).toEqual([]);
  });

  it("leaves an excluded attendee out of a platform's transcript by the name the platform gives", async () => {
    const id = await meeting();
    await tokenFor(id);
    const shown = await h.run<{
      attendees: { id: string; actor_id: string | null; name: string }[];
    }>("get-meeting", "requester", on(id));
    const reviewer = shown.attendees.find((a) => a.actor_id === h.people.reviewer.id);
    await h.run("record-consent", "requester", {
      ...on(id),
      kind: "speaker_excluded",
      attendee_id: reviewer?.id,
    });
    const model = { name: "teams", version: "webvtt" };
    const cue = (startsMs: number, who: string, text: string) => ({
      startsMs,
      endsMs: startsMs + 1000,
      text,
      channel: null,
      speakerLabel: who,
      speakerSource: "platform" as const,
      model,
    });
    await h.inContext("requester", (ctx) =>
      appendSegments(
        ctx,
        { meetingId: id, projectId: h.organization.projectId, adapter: "platform" },
        [
          cue(0, h.people.requester.displayName, "Thanks for joining."),
          cue(1000, reviewer?.name ?? "", "Please leave me out."),
          cue(2000, "Ana Ruiz", "The quote is attached."),
        ],
      ),
    );
    const listed = await h.run<{
      items: { text: string; speaker_label: string | null; excluded: boolean }[];
    }>("list-transcript-segments", "requester", on(id));
    expect(listed.items.map((i) => [i.speaker_label, i.text, i.excluded])).toEqual([
      [h.people.requester.displayName, "Thanks for joining.", false],
      [null, "", true],
      ["Ana Ruiz", "The quote is attached.", false],
    ]);
  });

  it("keeps the others' words from the moment the capture shows capturing, where every member must acknowledge (service E-4)", async () => {
    await h.run("update-organization-settings", "admin", {
      meetings: { acknowledgement: "all_explicit" },
    });
    try {
      const id = await meeting();
      const s = await connect(id);
      await noticed(id);
      const state = async () =>
        (await h.run<{ capture_state: string }>("get-meeting", "requester", on(id))).capture_state;
      expect(await state()).toBe("starting");
      await send(s.conn, audio(1, 0, 2));
      await expect.poll(() => s.of("final").filter((f) => f.channel === 1).length).toBe(2);
      await relay().flushAll();
      expect(await stored(id)).toEqual([]);
      await h.run("record-consent", "reviewer", { ...on(id), kind: "acknowledged" });
      expect(await state()).toBe("capturing");
      await send(s.conn, audio(1, 2000, 1));
      await h.run("stop-capture", "requester", on(id));
      expect((await stored(id)).map((r) => r.text)).toEqual(["second 3 on 1"]);
    } finally {
      await h.run("update-organization-settings", "admin", { meetings: { acknowledgement: null } });
    }
  });

  it("keeps nothing a stream holds once the stored capture is paused without its settle, and settles the stream (service E-6)", async () => {
    const id = await meeting();
    const s = await connect(id);
    await noticed(id);
    await send(s.conn, audio(0, 0, 2));
    await expect.poll(() => s.of("final").length).toBe(2);
    // Paused in the database, its after-commit settle lost (or made in another process).
    await h.sql("requester", (tx) =>
      tx.execute(sql`UPDATE meetings SET capture_state = 'paused' WHERE id = ${id}`),
    );
    await relay().flushAll();
    expect(await stored(id)).toEqual([]);
    await expect.poll(() => s.of("state").at(-1)?.capture_state).toBe("paused");
  });

  /**
   * The API starts a connect and a close with nothing waiting on them, so a rejection would end
   * the process (quality api B-1): each failure is logged and answered instead. A relay of the
   * test's own keeps what it logs.
   */
  describe("a capture that fails to start or to end", () => {
    const ownRelay = () => {
      const logged: string[] = [];
      const relay = createCaptureRelay(h.deps, { log: (message) => logged.push(message) });
      return { relay, logged };
    };
    const grantOf = (meetingId: string) => ({
      meetingId,
      projectId: h.organization.projectId,
      caller: h.caller("requester"),
    });
    const startReason = "Capture could not start. Start capture again.";

    it("answers null and closes 1011 when the capture cannot be read", async () => {
      const { relay, logged } = ownRelay();
      const s = fakeSocket();
      // An id the database refuses: the capture's read fails, as a lost connection's would.
      const { token } = relay.issue(grantOf("not-a-meeting"));
      await expect(relay.connect(token, "not-a-meeting", s.socket)).resolves.toBeNull();
      expect(s.record.closed).toEqual({ code: CLOSE.failed, reason: startReason });
      expect(logged).toEqual(["Capture could not start."]);
      await relay.close();
    });

    it("drops the stream when its ready message cannot be sent", async () => {
      const id = await meeting();
      await tokenFor(id);
      const { relay, logged } = ownRelay();
      const s = fakeSocket();
      s.socket.send = () => {
        throw new Error("The socket is gone.");
      };
      const { token } = relay.issue(grantOf(id));
      await expect(relay.connect(token, id, s.socket)).resolves.toBeNull();
      expect(s.record.closed).toEqual({ code: CLOSE.failed, reason: startReason });
      expect(logged).toEqual(["Capture could not start."]);
      // No stream is left behind: closing the relay finishes none, so the socket hears nothing.
      s.record.closed = null;
      await relay.close();
      expect(s.record.closed).toBeNull();
      await h.run("stop-capture", "requester", on(id));
    });

    it("logs a close that fails, and resolves", async () => {
      const id = await meeting();
      await tokenFor(id);
      const { relay, logged } = ownRelay();
      const s = fakeSocket();
      const { token } = relay.issue(grantOf(id));
      const conn = await relay.connect(token, id, s.socket);
      expect(conn).not.toBeNull();
      s.socket.close = () => {
        throw new Error("The socket is gone.");
      };
      await expect(conn?.closed()).resolves.toBeUndefined();
      expect(logged).toContain("Capture did not end cleanly.");
      await relay.close();
      await h.run("stop-capture", "requester", on(id));
    });
  });
});

/** The relay's per-Meeting queue (service E-15). */
describe("keyedSerial", () => {
  it("runs each key's calls in order, after a failure too, and another key's apart", async () => {
    const serial = keyedSerial();
    const order: string[] = [];
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const first = serial.run("a", async () => {
      await held;
      order.push("a1");
      throw new Error("first fails");
    });
    const second = serial.run("a", async () => {
      order.push("a2");
    });
    await serial.run("b", async () => {
      order.push("b1");
    });
    release();
    await expect(first).rejects.toThrow("first fails");
    await second;
    expect(order).toEqual(["b1", "a1", "a2"]);
  });

  it("forgets a key once its last call has settled", async () => {
    const serial = keyedSerial();
    const first = serial.run("a", async () => "one");
    const second = serial.run("a", async () => {
      throw new Error("two fails");
    });
    expect(serial.size()).toBe(1);
    await first;
    await expect(second).rejects.toThrow("two fails");
    await expect.poll(() => serial.size()).toBe(0);
  });
});
