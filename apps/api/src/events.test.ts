import { randomUUID } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

const HEARTBEAT_MS = 300;

type Streamed = {
  type: string;
  id?: string;
  project_id?: string | null;
  case_id?: string | null;
};

/**
 * A stream read continuously in the background, as a browser reads it, so the server never waits
 * on a full buffer; each `until` takes the events from where the last one stopped.
 */
function frames(response: Response) {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const received: Streamed[] = [];
  let taken = 0;
  let ended = false;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  void (async () => {
    let buffer = "";
    try {
      for (;;) {
        const read = await reader.read();
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const frame of parts) {
          const id = /^id: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (data) received.push({ ...(JSON.parse(data) as Streamed), ...(id ? { id } : {}) });
        }
      }
    } catch {
      // Cancelled by `close`.
    } finally {
      ended = true;
    }
  })();
  return {
    async until(match: (event: Streamed) => boolean, deadlineMs = 15_000): Promise<Streamed[]> {
      const seen: Streamed[] = [];
      const deadline = Date.now() + deadlineMs;
      while (Date.now() < deadline) {
        const next = received[taken];
        if (next) {
          taken += 1;
          seen.push(next);
          if (match(next)) return seen;
        } else if (ended) {
          break;
        } else {
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      throw new Error(`The stream ended or timed out after ${JSON.stringify(seen)}`);
    },
    close: () => reader.cancel().catch(() => {}),
  };
}

describe.skipIf(!hasDatabase())("the event stream", () => {
  let t: TestApp;
  beforeAll(async () => {
    // Pages of two, so a wake with more to send reads page after page.
    t = await testApp({
      streamTiming: { heartbeatMs: HEARTBEAT_MS, pollEveryTicks: 1000, page: 2 },
    });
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
    const stream = frames(response);
    const events = await stream.until((e) => {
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
    await stream.close();
  });

  /**
   * A second Project, Facilities, where the reviewer holds no Role and the requester may start
   * Cases, and a way to start a purchase in either Project. Made once for the tests that need it.
   */
  let projects:
    | Promise<{
        home: string;
        elsewhere: string;
        start(projectId: string, vendor: string): Promise<string>;
      }>
    | undefined;
  const twoProjects = () => {
    projects ??= (async () => {
      const { harness } = t;
      const home = harness.organization.projectId;
      const elsewhere = uuidv7();
      await harness.sql("admin", (tx) =>
        tx.execute(
          sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
              VALUES (${elsewhere}, ${harness.organization.organizationId}, 'Facilities', ${`facilities-${elsewhere.slice(-6)}`}, ${harness.people.admin.id})`,
        ),
      );
      const installed = await t.app.request(`/api/v1/projects/${elsewhere}/enable-template`, {
        method: "POST",
        headers: await t.headersFor("admin"),
        body: JSON.stringify({ template: "purchase-request" }),
      });
      expect(installed.status).toBe(201);
      const elsewhereProcess = ((await installed.json()) as { process: { id: string } }).process.id;
      await harness.grantRole("requester", "Contributor", elsewhere);
      await harness.grantRole("requester", "Requester", elsewhere);
      const homeProcess = (await harness.installPurchaseRequest()).processId;
      const start = async (projectId: string, vendor: string) => {
        const response = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
          method: "POST",
          headers: await t.headersFor("requester"),
          body: JSON.stringify({
            process_id: projectId === home ? homeProcess : elsewhereProcess,
            intake_values: { amount: { amount: "10", currency: "USD" }, vendor, reason: "Because" },
          }),
        });
        expect(response.status).toBe(201);
        return ((await response.json()) as { case: { id: string } }).case.id;
      };
      return { home, elsewhere, start };
    })();
    return projects;
  };

  it("a Member whose Roles cover only one Project receives that Project's events and none of another Project's", async () => {
    const { harness } = t;
    const { home, elsewhere, start } = await twoProjects();

    // A browser that accepts gzip still gets the stream as it is written, never held back.
    const response = await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor("reviewer"), "accept-encoding": "gzip" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    // The other Project's Case starts first and the home Project's after it, so once the home
    // Project's event arrives, any event of the other Project would already have been sent.
    let started: Promise<string[]> | undefined;
    const stream = frames(response);
    const events = await stream.until((e) => {
      if (e.type === "heartbeat" && !started) {
        started = (async () => [await start(elsewhere, "Elsewhere"), await start(home, "Home")])();
      }
      return e.type === "case.command_applied" && e.project_id === home;
    });
    await stream.close();
    const [elsewhereCase] = (await started) ?? [];
    const delivered = events.filter((e) => e.type !== "heartbeat");
    expect(delivered.some((e) => e.type === "case.command_applied" && e.project_id === home)).toBe(
      true,
    );
    expect(delivered.filter((e) => e.project_id === elsewhere)).toEqual([]);
    expect(delivered.every((e) => e.project_id === home || e.project_id === null)).toBe(true);
    // The other Project's Case did write its events; the reviewer was not sent them.
    const written = await harness.sql("admin", (tx) =>
      tx.execute(
        sql`SELECT count(*)::int AS n FROM events WHERE project_id = ${elsewhere} AND case_id = ${elsewhereCase}`,
      ),
    );
    expect(written.rows[0]?.n).toBeGreaterThan(0);
  });

  it("moves its cursor past another Project's events, so a quiet Project's Member never reads them again", async () => {
    const { harness } = t;
    const { home, elsewhere, start } = await twoProjects();
    const after = vi.spyOn(t.service.events, "after");
    try {
      const response = await t.app.request("/api/v1/events/stream", {
        headers: { cookie: await t.cookieFor("reviewer") },
      });
      expect(response.status).toBe(200);
      const stream = frames(response);
      await stream.until((e) => e.type === "heartbeat");
      // Many events in the other Project, each announced by its own notification.
      for (let i = 0; i < 4; i++) await start(elsewhere, `Busy ${i}`);
      const [newest] = (
        await harness.sql("admin", (tx) =>
          tx.execute(
            sql`SELECT max(sequence) AS sequence FROM events WHERE project_id = ${elsewhere}`,
          ),
        )
      ).rows as { sequence: string }[];
      const past = Number(newest?.sequence);
      // The stream woke for them and sent nothing; its next read starts after the last of them.
      // A wake with no sequence asks for that next read, as a poll would, once the notifications land.
      const deadline = Date.now() + 10_000;
      while (!after.mock.calls.some(([, from]) => from !== null && from >= past)) {
        if (Date.now() > deadline) break;
        t.hub.wake(harness.organization.organizationId);
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(after.mock.calls.some(([, from]) => from !== null && from >= past)).toBe(true);
      // Then one event in the Member's own Project arrives, read from past the other Project's.
      const quiet = await start(home, "Quiet");
      const seen = await stream.until((e) => e.type === "case.command_applied");
      expect(seen.filter((e) => e.project_id === elsewhere)).toEqual([]);
      expect(seen.find((e) => e.type === "case.command_applied")?.case_id).toBe(quiet);
      await stream.close();
    } finally {
      after.mockRestore();
    }
  });

  it("delivers an event committed after one whose id is higher, as another process's clock can mint", async () => {
    const { harness } = t;
    const response = await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor("admin") },
    });
    const stream = frames(response);
    await stream.until((e) => e.type === "heartbeat");
    const ms = (Date.now() + 365 * 86_400_000).toString(16).padStart(12, "0");
    const ahead = `${ms.slice(0, 8)}-${ms.slice(8)}-7${randomUUID().slice(15)}`;
    await harness.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, created_by_actor_id)
            VALUES (${ahead}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', ${harness.people.admin.id})`,
      ),
    );
    t.hub.wake(harness.organization.organizationId);
    await stream.until((e) => e.id === ahead);
    const started = await harness.startPurchase({ amount: "10", vendor: "After ahead" });
    const seen = await stream.until((e) => e.type === "case.command_applied");
    const applied = seen.find((e) => e.type === "case.command_applied");
    expect(applied?.case_id).toBe(started.case.id);
    expect((applied?.id as string) < ahead).toBe(true);
    await stream.close();
  });

  it("sends a backlog of several pages on one wake, each event once and in order", async () => {
    const { harness } = t;
    const stream = frames(
      await t.app.request("/api/v1/events/stream", {
        headers: { cookie: await t.cookieFor("admin") },
      }),
    );
    await stream.until((e) => e.type === "heartbeat");
    const ids = Array.from({ length: 5 }, () => uuidv7());
    await harness.sql("admin", async (tx) => {
      for (const id of ids) {
        await tx.execute(
          sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, created_by_actor_id)
              VALUES (${id}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', ${harness.people.admin.id})`,
        );
      }
    });
    t.hub.wake(harness.organization.organizationId);
    const seen = await stream.until((e) => e.id === ids.at(-1));
    expect(seen.filter((e) => e.type !== "heartbeat").map((e) => e.id)).toEqual(ids);
    await stream.close();
  });
});

describe.skipIf(!hasDatabase())("an open stream after sign-out", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({ streamTiming: { heartbeatMs: 100, pollEveryTicks: 1 } });
  });
  afterAll(async () => {
    await t.close();
  });

  it("ends at the next poll once its session is revoked", async () => {
    const cookie = await t.cookieFor("reviewer");
    const response = await t.app.request("/api/v1/events/stream", { headers: { cookie } });
    expect(response.status).toBe(200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await reader.read();
    const resolved = await t.service.sessions.resolve(cookie.split("=")[1] as string);
    if (!resolved) throw new Error("The session did not resolve.");
    await t.service.sessions.revoke({ resolved, channel: "web" });
    const deadline = Date.now() + 10_000;
    let ended = false;
    while (!ended && Date.now() < deadline) ended = (await reader.read()).done;
    expect(ended).toBe(true);
  });

  it("ends within a poll's time however often its Organization wakes it", async () => {
    const cookie = await t.cookieFor("requester");
    const response = await t.app.request("/api/v1/events/stream", { headers: { cookie } });
    // Read as a browser reads, so the stream never waits on a full buffer.
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let ended = false;
    void (async () => {
      while (!(await reader.read()).done);
      ended = true;
    })();
    const until = async (done: () => boolean) => {
      const deadline = Date.now() + 10_000;
      while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    };
    // A wake lands during every read, so once woken the stream never waits between reads.
    const read = t.service.events.after.bind(t.service.events);
    const busy = vi.spyOn(t.service.events, "after").mockImplementation((...args) => {
      t.hub.wake(t.harness.organization.organizationId);
      return read(...args);
    });
    try {
      t.hub.wake(t.harness.organization.organizationId);
      await until(() => busy.mock.calls.length >= 5);
      const resolved = await t.service.sessions.resolve(cookie.split("=")[1] as string);
      if (!resolved) throw new Error("The session did not resolve.");
      await t.service.sessions.revoke({ resolved, channel: "web" });
      await until(() => ended);
      expect(busy.mock.calls.length).toBeGreaterThanOrEqual(5);
      expect(ended).toBe(true);
    } finally {
      busy.mockRestore();
      await reader.cancel().catch(() => {});
    }
  });
});
