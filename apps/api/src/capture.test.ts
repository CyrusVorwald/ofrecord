import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CAPTURE_PROTOCOL, type CaptureServer, captureServer, earlyFrames } from "./capture.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

const BYTES_PER_MS = 32;

/** A frame: the channel, its place in the capture in milliseconds, and `ms` of silence. */
function frame(channel: number, offsetMs: number, ms: number): Uint8Array {
  const out = new Uint8Array(5 + ms * BYTES_PER_MS);
  out[0] = channel;
  new DataView(out.buffer).setUint32(1, offsetMs);
  return out;
}

type Message = { type: string; [key: string]: unknown };

/** A client socket that keeps every message and how it closed. */
function client(url: string, protocols: string[]) {
  const ws = new WebSocket(url, protocols);
  ws.binaryType = "arraybuffer";
  const messages: Message[] = [];
  let closed: { code: number; reason: string } | null = null;
  ws.onmessage = (e) => messages.push(JSON.parse(String(e.data)));
  const done = new Promise<void>((resolve) => {
    ws.onclose = (e) => {
      closed = { code: e.code, reason: e.reason };
      resolve();
    };
  });
  const opened = new Promise<boolean>((resolve) => {
    ws.onopen = () => resolve(true);
    ws.onerror = () => resolve(false);
  });
  const until = async (type: string, deadline = Date.now() + 10_000) => {
    while (Date.now() < deadline) {
      const found = messages.find((m) => m.type === type);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`No ${type} in ${JSON.stringify(messages)}`);
  };
  return { ws, messages, opened, done, until, closed: () => closed };
}

describe("frames sent before the capture opens (N-capture-buffer)", () => {
  it("are held in order up to a bound, and refused past it", () => {
    const early = earlyFrames(10);
    expect(early.push(new Uint8Array(6), true)).toBe(true);
    expect(early.push(new Uint8Array(4), false)).toBe(true);
    expect(early.push(new Uint8Array(1), true)).toBe(false);
    expect(early.take().map(([f, b]) => [f.byteLength, b])).toEqual([
      [6, true],
      [4, false],
    ]);
    expect(early.push(new Uint8Array(10), true)).toBe(true);
    // The bound's purpose (T:T-9): sixteen frames of the most a frame holds, and not a byte more.
    const bounded = earlyFrames();
    for (let i = 0; i < 16; i += 1) expect(bounded.push(new Uint8Array(64_005), true)).toBe(true);
    expect(bounded.push(new Uint8Array(1), true)).toBe(false);
    expect(bounded.take()).toHaveLength(16);
  });
});

/**
 * The capture socket (docs/api-surface.md, Workspace and meetings): the dev profile's fixture
 * transcript over a real WebSocket, the token as a subprotocol, and the browser's origin checked.
 */
describe.skipIf(!hasDatabase())("the capture socket", () => {
  let t: TestApp;
  let server: Server;
  let capture: CaptureServer;
  let base: string;
  let caseId: string;
  beforeAll(async () => {
    t = await testApp({ nativeMeetings: true });
    await t.harness.installPurchaseRequest();
    caseId = (await t.harness.submittedPurchase()).id;
    capture = captureServer(t.service, new URL(t.profile.publicUrl).origin);
    server = createServer((_, response) => response.writeHead(404).end());
    server.on("upgrade", (request, socket, head) => {
      if (!capture.upgrade(request, socket, head)) socket.destroy();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    capture?.close();
    await new Promise((r) => server?.close(r));
    await t?.close();
  });

  const call = async (path: string, body: unknown) => {
    const response = await t.app.request(`/api/v1${path}`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: JSON.stringify(body),
    });
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    return (await response.json()) as Record<string, string>;
  };
  const startMeeting = async () => {
    const projectId = t.harness.organization.projectId;
    const meeting = await call(`/projects/${projectId}/meetings`, {
      case_id: caseId,
      title: "Risk review",
      starts_at: "2026-10-15T14:00:00Z",
    });
    const started = await call(`/projects/${projectId}/meetings/${meeting.id}/start-capture`, {});
    return {
      projectId,
      meetingId: meeting.id as string,
      status: started.status,
      socket: started.socket as string,
      token: started.token as string,
      takes: started.takes,
    };
  };

  it("streams the fixture's audio to the relay and stores only finals, written when capture stops", async () => {
    const s = await startMeeting();
    expect(s).toMatchObject({ status: "starting", takes: "audio" });
    const c = client(`${base}${s.socket}`, [CAPTURE_PROTOCOL, `token.${s.token}`]);
    expect(await c.opened).toBe(true);
    expect(c.ws.protocol).toBe(CAPTURE_PROTOCOL);
    expect(await c.until("ready")).toMatchObject({
      resume_from_ms: { 0: 0, 1: 0 },
      adapter: "fixture",
    });
    // Twelve seconds of the capturing person's channel: the demo's spoken notice, heard in full.
    for (let at = 0; at < 12_000; at += 1000) c.ws.send(frame(0, at, 1000));
    expect(await c.until("interim")).toMatchObject({ channel: 0 });
    const final = await c.until("final");
    expect(final.text).toMatch(/^Before we start: this meeting is transcribed by OfRecord/);
    await call(`/projects/${s.projectId}/meetings/${s.meetingId}/stop-capture`, {});
    await c.done;
    expect(c.closed()).toEqual({ code: 1000, reason: "Capture stopped." });
    const listed = await t.app.request(
      `/api/v1/projects/${s.projectId}/meetings/${s.meetingId}/segments`,
      { headers: await t.headersFor("requester") },
    );
    const { items } = (await listed.json()) as {
      items: { text: string; model: { adapter: string } }[];
    };
    expect(items.map((i) => [i.model.adapter, i.text.slice(0, 16)])).toEqual([
      ["fixture", "Before we start:"],
    ]);
  });

  it("refuses an upgrade with no token or from another site, and a spent token with 4401", async () => {
    const s = await startMeeting();
    const none = client(`${base}${s.socket}`, [CAPTURE_PROTOCOL]);
    expect(await none.opened).toBe(false);
    const elsewhere = new WebSocket(`${base}${s.socket}`, {
      protocols: [CAPTURE_PROTOCOL, `token.${s.token}`],
      headers: { origin: "https://elsewhere.example" },
    } as never);
    const refused = await new Promise<boolean>((resolve) => {
      elsewhere.onopen = () => resolve(false);
      elsewhere.onerror = () => resolve(true);
    });
    expect(refused).toBe(true);
    const first = client(`${base}${s.socket}`, [CAPTURE_PROTOCOL, `token.${s.token}`]);
    await first.until("ready");
    first.ws.close();
    await first.done;
    const again = client(`${base}${s.socket}`, [CAPTURE_PROTOCOL, `token.${s.token}`]);
    await again.done;
    expect(again.closed()?.code).toBe(4401);
  });
});
