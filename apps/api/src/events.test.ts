import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

const HEARTBEAT_MS = 300;

/** Reads server-sent events until `until` matches one, or the deadline passes. */
async function collect(
  response: Response,
  until: (event: { type: string }) => boolean,
  deadlineMs = 15_000,
): Promise<{ type: string; id?: string }[]> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const seen: { type: string; id?: string }[] = [];
  let buffer = "";
  const deadline = Date.now() + deadlineMs;
  try {
    while (Date.now() < deadline) {
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((r) =>
          setTimeout(() => r({ done: true, value: undefined }), deadline - Date.now()),
        ),
      ]);
      if (next.done) break;
      buffer += decoder.decode(next.value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const id = /^id: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (!data) continue;
        const event = JSON.parse(data) as { type: string };
        seen.push({ type: event.type, ...(id ? { id } : {}) });
        if (until(event)) return seen;
      }
    }
    return seen;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

describe.skipIf(!hasDatabase())("the event stream", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({ streamTiming: { heartbeatMs: HEARTBEAT_MS, pollEveryTicks: 1000 } });
    await t.harness.installPurchaseRequest();
  });
  afterAll(async () => {
    await t.close();
  });

  it("requires a session, then delivers the events a command writes, each with its id", async () => {
    expect((await t.app.request("/api/v1/events/stream")).status).toBe(401);
    const response = await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    // The first heartbeat says the stream has taken its starting point; only then does the command run.
    let heartbeats = 0;
    let issued: Promise<unknown> | undefined;
    const events = await collect(response, (e) => {
      if (e.type === "heartbeat") {
        heartbeats += 1;
        if (heartbeats === 2) {
          issued = t.harness.startPurchase({ amount: "10", vendor: "Streamed" });
        }
      }
      return e.type === "case.command_applied";
    });
    const applied = events.find((e) => e.type === "case.command_applied");
    expect(applied, JSON.stringify(events)).toBeTruthy();
    expect(applied?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(heartbeats).toBeGreaterThanOrEqual(2);
    await issued;
  });
});
