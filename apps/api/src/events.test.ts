import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { uuidv7 } from "@ofrecord/db/ids";
import { databaseUrl, type PausableProxy, startProxy } from "@ofrecord/db/testing";
import { ServiceError } from "@ofrecord/service";
import { ensureRole, sql } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

const HEARTBEAT_MS = 300;

type Streamed = {
  type: string;
  id?: string;
  sync_id?: string;
  /** The frame's SSE id: the stream's cursor (ADR 0011). */
  sse_id?: string;
  /** The frame's SSE event name, when it has one. */
  event?: string;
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
          const event = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (data)
            received.push({
              ...(JSON.parse(data) as Streamed),
              ...(id ? { sse_id: id } : {}),
              ...(event ? { event } : {}),
            });
        }
      }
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
          await sleep(20);
        }
      }
      throw new Error(`The stream ended or timed out after ${JSON.stringify(seen)}`);
    },
    close: () => reader.cancel().catch(() => {}),
    ended: () => ended,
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
    await t?.close();
  });

  it("requires a session, then delivers the events a command writes, each with its id", async () => {
    expect((await t.app.request("/api/v1/events/stream")).status).toBe(401);
    const response = await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    // No proxy between may compress or buffer it (runtime R4-2).
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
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
    // The SSE id is the event's place in the change feed; a heartbeat carries the cursor too.
    expect(applied?.sse_id).toMatch(/^\d+$/);
    expect(applied?.sse_id).toBe(applied?.sync_id);
    for (const e of events.filter((x) => x.type === "heartbeat")) expect(e.sse_id).toMatch(/^\d+$/);
    expect(heartbeats).toBeGreaterThanOrEqual(2);
    await issued;
    await stream.close();
  });

  it("tells a Member's own streams alone that their unsent words changed, with no words and no id", async () => {
    const caseId = (await t.harness.submittedPurchase()).id;
    const open = async (person: "reviewer" | "requester") =>
      frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor(person) },
        }),
      );
    const mine = await open("reviewer");
    const theirs = await open("requester");
    await mine.until((e) => e.type === "heartbeat");
    await theirs.until((e) => e.type === "heartbeat");
    await t.harness.run("save-unsent-text", "reviewer", {
      case_id: caseId,
      place: "comment",
      body: "Sentinel typed elsewhere",
    });
    const told = (await mine.until((e) => e.type === "unsent_text.changed")).at(-1);
    expect(told).toMatchObject({ case_id: caseId, record_id: null, place: "comment" });
    expect(told?.sse_id).toBeUndefined();
    expect(JSON.stringify(told)).not.toContain("Sentinel");
    // The requester's stream hears their own change, and never heard the reviewer's before it.
    await t.harness.run("save-unsent-text", "requester", {
      case_id: caseId,
      place: "reason:budget",
      body: "Mine",
    });
    const heard = await theirs.until((e) => e.type === "unsent_text.changed");
    expect(heard.filter((e) => e.type === "unsent_text.changed")).toEqual([
      expect.objectContaining({ place: "reason:budget" }),
    ]);
    await mine.close();
    await theirs.close();
  });

  it("tells those who may save a definition's versions that another started or ended a draft of it, with no words (AU-11)", async () => {
    const { processId } = await t.harness.installPurchaseRequest();
    await t.harness.sql("admin", (tx) =>
      ensureRole(
        tx,
        {
          organizationId: t.harness.organization.organizationId,
          actorId: t.harness.people.admin.id,
        },
        "Stream definer",
        ["project.read", "project.definitions.manage"],
      ),
    );
    await t.harness.grantRole("reviewer", "Stream definer");
    const open = async (person: "reviewer" | "requester") =>
      frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor(person) },
        }),
      );
    const definer = await open("reviewer");
    const requester = await open("requester");
    await definer.until((e) => e.type === "heartbeat");
    await requester.until((e) => e.type === "heartbeat");
    const save = (body: string) =>
      t.harness.run("save-unsent-text", "admin", { process_id: processId, place: "version", body });
    await save(JSON.stringify({ value: "Sentinel draft words" }));
    const told = (await definer.until((e) => e.type === "version_draft.changed")).at(-1);
    expect(told).toMatchObject({
      kind: "process",
      definition_id: processId,
      actor_id: t.harness.people.admin.id,
    });
    expect(told?.sse_id).toBeUndefined();
    expect(JSON.stringify(told)).not.toContain("Sentinel");
    // Typing on within the minute tells no one again; ending the draft does.
    await save(JSON.stringify({ value: "Sentinel more words" }));
    await save("");
    const ended = await definer.until((e) => e.type === "version_draft.changed");
    expect(ended.filter((e) => e.type === "version_draft.changed")).toHaveLength(1);
    // The requester, who may not save its versions, heard none of it.
    await t.harness.run("save-unsent-text", "requester", {
      process_id: processId,
      place: "intake",
      body: "{}",
    });
    const heard = await requester.until((e) => e.type === "unsent_text.changed");
    expect(heard.some((e) => e.type === "version_draft.changed")).toBe(false);
    await definer.close();
    await requester.close();
  });

  /** Runtime R3-1: a draft's notice reaches every stream at each keystroke, so none may read per notice. */
  it("reads where a reader may define once when the stream opens, never once per notice", async () => {
    const requester = t.harness.people.requester.id;
    const definer = vi.spyOn(t.service.events, "definer");
    const stream = frames(
      await t.app.request("/api/v1/events/stream", {
        headers: { cookie: await t.cookieFor("requester") },
      }),
    );
    try {
      await stream.until((e) => e.type === "heartbeat");
      for (let i = 0; i < 5; i += 1)
        t.hub.tellDefiners(t.harness.organization.organizationId, {
          actor_id: t.harness.people.admin.id,
          project_id: null,
          kind: "process",
          definition_id: randomUUID(),
        });
      await stream.until((e) => e.type === "heartbeat");
      await stream.until((e) => e.type === "heartbeat");
      const reads = definer.mock.calls.filter(([session]) => session.actorId === requester);
      expect(reads).toHaveLength(1);
    } finally {
      definer.mockRestore();
      await stream.close();
    }
  });

  it("ends a stream whose permission read fails, logging it as a busy database's one line", async () => {
    const busy = new ServiceError("unavailable", "OfRecord is busy. Try again in a moment.");
    const definer = vi.spyOn(t.service.events, "definer").mockRejectedValueOnce(busy);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const stream = frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor("requester") },
        }),
      );
      await expect(stream.until(() => false, 5_000)).rejects.toThrow(/ended or timed out/);
      expect(stream.ended()).toBe(true);
      expect(warned.mock.calls.map((call) => String(call[0]))).toContainEqual(
        expect.stringMatching(/unavailable: OfRecord is busy/),
      );
      expect(failed).not.toHaveBeenCalled();
    } finally {
      definer.mockRestore();
      warned.mockRestore();
      failed.mockRestore();
    }
  });

  /** Quality api A-24: Hono's own handler would log the raw error with console.error. */
  it("logs a read that fails mid-stream once, as a busy database's one line, and ends the stream", async () => {
    const busy = new ServiceError("unavailable", "OfRecord is busy. Try again in a moment.");
    const after = vi.spyOn(t.service.events, "after").mockRejectedValueOnce(busy);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const stream = frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor("requester") },
        }),
      );
      await expect(stream.until(() => false, 5_000)).rejects.toThrow(/ended or timed out/);
      expect(stream.ended()).toBe(true);
      expect(warned.mock.calls.map((call) => String(call[0]))).toContainEqual(
        expect.stringMatching(/unavailable: OfRecord is busy/),
      );
      expect(failed).not.toHaveBeenCalled();
    } finally {
      after.mockRestore();
      warned.mockRestore();
      failed.mockRestore();
    }
  });

  it("tells a Member's own streams alone that their display of a list changed, so another page follows", async () => {
    const projectId = t.harness.organization.projectId;
    const open = async (person: "reviewer" | "requester") =>
      frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor(person) },
        }),
      );
    const mine = await open("reviewer");
    const theirs = await open("requester");
    await mine.until((e) => e.type === "heartbeat");
    await theirs.until((e) => e.type === "heartbeat");
    await t.harness.run("set-view-preference", "reviewer", {
      project_id: projectId,
      view_key: "builtin:all",
      display: { group: "stage" },
    });
    const told = (await mine.until((e) => e.type === "view_preference.changed")).at(-1);
    expect(told).toMatchObject({ project_id: projectId, view_key: "builtin:all" });
    expect(told?.sse_id).toBeUndefined();
    await t.harness.run("reset-view-preference", "requester", {
      project_id: projectId,
      view_key: "builtin:active",
    });
    const heard = await theirs.until((e) => e.type === "view_preference.changed");
    expect(heard.filter((e) => e.type === "view_preference.changed")).toEqual([
      expect.objectContaining({ view_key: "builtin:active" }),
    ]);
    await mine.close();
    await theirs.close();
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
            intake_values: {
              amount: { amount: "10", currency: "USD" },
              item: vendor,
              vendor,
              reason: "Because",
            },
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

    // A browser that accepts Brotli and gzip still gets the stream as it is written, never held back.
    const response = await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor("reviewer"), "accept-encoding": "br, gzip" },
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
    await vi.waitFor(
      () => {
        t.hub.wake(harness.organization.organizationId);
        expect(after.mock.calls.some(([, from]) => from !== null && from >= past)).toBe(true);
      },
      { timeout: 10_000, interval: 50 },
    );
    // Then one event in the Member's own Project arrives, read from past the other Project's.
    const quiet = await start(home, "Quiet");
    const seen = await stream.until((e) => e.type === "case.command_applied");
    expect(seen.filter((e) => e.project_id === elsewhere)).toEqual([]);
    expect(seen.find((e) => e.type === "case.command_applied")?.case_id).toBe(quiet);
    await stream.close();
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
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
            VALUES (${ahead}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', now(), ${harness.people.admin.id})`,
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
          sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
              VALUES (${id}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', now(), ${harness.people.admin.id})`,
        );
      }
    });
    t.hub.wake(harness.organization.organizationId);
    const seen = await stream.until((e) => e.id === ids.at(-1));
    expect(seen.filter((e) => e.type !== "heartbeat").map((e) => e.id)).toEqual(ids);
    await stream.close();
  });
});

/** The cursor a stream's heartbeat carries once it has started. */
async function cursorOf(t: TestApp, person: "admin" | "reviewer") {
  const stream = frames(
    await t.app.request("/api/v1/events/stream", {
      headers: { cookie: await t.cookieFor(person) },
    }),
  );
  const [heartbeat] = await stream.until((e) => e.type === "heartbeat");
  await stream.close();
  return heartbeat?.sse_id as string;
}

describe.skipIf(!hasDatabase())("a stream that resumes (ADR 0011)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({
      streamTiming: { heartbeatMs: HEARTBEAT_MS, pollEveryTicks: 1000, resumeEvents: 40 },
    });
    await t.harness.installPurchaseRequest();
  });
  afterAll(async () => {
    await t?.close();
  });

  it("replays from Last-Event-ID what it missed while closed, in order, then goes on", async () => {
    const cursor = await cursorOf(t, "admin");
    const started = await t.harness.startPurchase({ amount: "10", vendor: "While away" });
    const stream = frames(
      await t.app.request("/api/v1/events/stream", {
        headers: { cookie: await t.cookieFor("admin"), "last-event-id": cursor },
      }),
    );
    const seen = await stream.until((e) => e.type === "case.command_applied");
    expect(seen.filter((e) => e.event === "reset")).toEqual([]);
    expect(seen.find((e) => e.type === "case.command_applied")?.case_id).toBe(started.case.id);
    const ids = seen.filter((e) => e.type !== "heartbeat").map((e) => Number(e.sse_id));
    expect(ids.every((id) => id > Number(cursor))).toBe(true);
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    await stream.close();
  });

  it("resumes from ?after= for a client that opens a new stream, as the Member reads it", async () => {
    const { harness } = t;
    const cursor = await cursorOf(t, "reviewer");
    await harness.revokeGrants("reviewer");
    try {
      await harness.startPurchase({ amount: "10", vendor: "Unseen" });
      const stream = frames(
        await t.app.request(`/api/v1/events/stream?after=${cursor}`, {
          headers: { cookie: await t.cookieFor("reviewer") },
        }),
      );
      // Nothing the reviewer may no longer read is replayed, and the heartbeat's cursor is past it.
      const seen = await stream.until((e) => e.type === "heartbeat");
      expect(seen.filter((e) => e.case_id || e.event === "reset")).toEqual([]);
      expect(Number(seen.at(-1)?.sse_id)).toBeGreaterThan(Number(cursor));
      await stream.close();
    } finally {
      await harness.grantRole("reviewer", "Contributor", harness.organization.projectId);
    }
  });

  it("sends a reset past the bound, for an id it cannot read, and for a cursor too old", async () => {
    const { harness } = t;
    const resetFor = async (headers: Record<string, string>, path = "/api/v1/events/stream") => {
      const stream = frames(
        await t.app.request(path, { headers: { cookie: await t.cookieFor("admin"), ...headers } }),
      );
      const [first] = await stream.until(() => true);
      await stream.close();
      return first;
    };
    // An id an older client kept, which is not a sequence.
    const old = await resetFor({ "last-event-id": uuidv7() });
    expect(old?.event).toBe("reset");
    expect(old?.type).toBe("reset");
    expect(old?.sse_id).toMatch(/^\d+$/);
    // More events than the bound after the cursor.
    const cursor = await cursorOf(t, "admin");
    const ids = Array.from({ length: 41 }, () => uuidv7());
    await harness.sql("admin", async (tx) => {
      for (const id of ids)
        await tx.execute(
          sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
              VALUES (${id}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', now(), ${harness.people.admin.id})`,
        );
    });
    expect((await resetFor({}, `/api/v1/events/stream?after=${cursor}`))?.event).toBe("reset");
    // Within the bound, but its first event is more than a day old by the server's clock.
    const recent = await cursorOf(t, "admin");
    await harness.startPurchase({ amount: "10", vendor: "Today" });
    expect((await resetFor({ "last-event-id": recent }))?.event).toBeUndefined();
    const stale = await cursorOf(t, "admin");
    const dayAgo = new Date(harness.clock.now().getTime() - 25 * 60 * 60 * 1000);
    await harness.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${harness.organization.organizationId}, NULL, 'record.updated', ${randomUUID()}, '{}', ${dayAgo}, ${harness.people.admin.id})`,
      ),
    );
    expect((await resetFor({ "last-event-id": stale }))?.event).toBe("reset");
    // A cursor ahead of the feed.
    const ahead = String(Number(await cursorOf(t, "admin")) + 1000);
    expect((await resetFor({ "last-event-id": ahead }))?.event).toBe("reset");
  });
});

describe.skipIf(!hasDatabase())("an open stream after sign-out", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({ streamTiming: { heartbeatMs: 100, pollEveryTicks: 1 } });
  });
  afterAll(async () => {
    await t?.close();
  });

  it("ends at the next poll once its session is revoked", async () => {
    const cookie = await t.cookieFor("reviewer");
    const response = await t.app.request("/api/v1/events/stream", { headers: { cookie } });
    expect(response.status).toBe(200);
    const stream = frames(response);
    await stream.until((e) => e.type === "heartbeat");
    const resolved = await t.service.sessions.resolve(cookie.split("=")[1] as string);
    if (!resolved) throw new Error("The session did not resolve.");
    await t.service.sessions.revoke({ resolved, channel: "web" });
    await expect.poll(stream.ended, { timeout: 10_000 }).toBe(true);
  });

  it("ends within a poll's time however often its Organization wakes it", async () => {
    const cookie = await t.cookieFor("requester");
    const response = await t.app.request("/api/v1/events/stream", { headers: { cookie } });
    const stream = frames(response);
    // A wake lands during every read, so once woken the stream never waits between reads.
    const read = t.service.events.after.bind(t.service.events);
    const busy = vi.spyOn(t.service.events, "after").mockImplementation((...args) => {
      t.hub.wake(t.harness.organization.organizationId);
      return read(...args);
    });
    try {
      t.hub.wake(t.harness.organization.organizationId);
      await expect
        .poll(() => busy.mock.calls.length, { timeout: 10_000, interval: 5 })
        .toBeGreaterThanOrEqual(5);
      const resolved = await t.service.sessions.resolve(cookie.split("=")[1] as string);
      if (!resolved) throw new Error("The session did not resolve.");
      await t.service.sessions.revoke({ resolved, channel: "web" });
      await expect.poll(stream.ended, { timeout: 10_000, interval: 5 }).toBe(true);
    } finally {
      await stream.close();
    }
  });
});

/**
 * Runtime R3-5: notifications sent while the listener's connection was down were gone, and the
 * streams caught up only at their next poll, a minute later.
 */
describe.skipIf(!hasDatabase())("the event stream across a lost listener", () => {
  let t: TestApp;
  let proxy: PausableProxy;
  beforeAll(async () => {
    proxy = await startProxy(databaseUrl() as string);
    // The poll never comes in this test's time, so only a wake delivers.
    t = await testApp({
      databaseUrl: proxy.url,
      listen: { probeMs: 200, answerMs: 300 },
      streamTiming: { heartbeatMs: 100, pollEveryTicks: 100_000 },
    });
    await t.harness.installPurchaseRequest();
  });
  afterAll(async () => {
    await t?.close();
    await proxy?.close();
  });

  it("delivers a change committed while its listener was down, once it listens again", async () => {
    const stream = frames(
      await t.app.request("/api/v1/events/stream", {
        headers: { cookie: await t.cookieFor("admin") },
      }),
    );
    await stream.until((e) => e.type === "heartbeat");
    await t.harness.startPurchase({ amount: "10", vendor: "Before the gap" });
    await stream.until((e) => e.type === "case.command_applied");
    // The connection goes silent and no new one gets through, so the commit lands in the gap.
    proxy.refuse();
    proxy.pause();
    await sleep(1_500);
    await t.harness.startPurchase({ amount: "20", vendor: "In the gap" });
    proxy.admit();
    const after = await stream.until((e) => e.type === "case.command_applied", 15_000);
    expect(after.some((e) => e.type === "case.command_applied")).toBe(true);
    await stream.close();
  });
});

/**
 * Runtime R3-6: every commit woke each open stream of the Organization into its own read on the
 * shared pool, so hundreds of streams could take every client from requests and the jobs worker.
 */
describe.skipIf(!hasDatabase())("the streams' share of the pool", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({
      streamShare: { readsAtOnce: 1 },
      streamTiming: { heartbeatMs: 100, pollEveryTicks: 100_000 },
    });
  });
  afterAll(async () => {
    await t?.close();
  });

  /** Two open streams, each past its first heartbeat. */
  const twoStreams = async () => {
    const open = async (person: "reviewer" | "requester") => {
      const stream = frames(
        await t.app.request("/api/v1/events/stream", {
          headers: { cookie: await t.cookieFor(person) },
        }),
      );
      await stream.until((e) => e.type === "heartbeat");
      return stream;
    };
    return [await open("reviewer"), await open("requester")];
  };
  const persons = ["reviewer", "requester"] as const;

  /** Holds each read of the changes until the test lets it go, and counts them by reader. */
  const holdReads = () => {
    const read = t.service.events.after.bind(t.service.events);
    const held: (() => void)[] = [];
    const by: string[] = [];
    let running = 0;
    let most = 0;
    let holding = true;
    const spy = vi.spyOn(t.service.events, "after").mockImplementation(async (...args) => {
      by.push(args[0].actorId);
      running += 1;
      most = Math.max(most, running);
      try {
        if (holding) await new Promise<void>((go) => held.push(go));
        return await read(...args);
      } finally {
        running -= 1;
      }
    });
    return {
      by,
      most: () => most,
      held: () => held.length,
      releaseAll: () => {
        holding = false;
        for (const go of held.splice(0)) go();
      },
      restore: () => spy.mockRestore(),
    };
  };

  it("runs one stream's read at a time at a share of 1", async () => {
    const streams = await twoStreams();
    const reads = holdReads();
    try {
      t.hub.wake(t.harness.organization.organizationId);
      await expect.poll(reads.held, { timeout: 5_000 }).toBe(1);
      await sleep(300);
      expect(reads.held()).toBe(1);
      reads.releaseAll();
      await expect.poll(() => reads.by.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
      expect(reads.most()).toBe(1);
    } finally {
      reads.restore();
      for (const s of streams) await s.close();
    }
  });

  /**
   * Plan review of sub-lane 2: a stream that had ended still ran every read it had queued, so a
   * browser reconnecting past its silence limit doubled the work in the line with each reopen.
   */
  it("drops the queued read of a stream that has ended", async () => {
    const streams = await twoStreams();
    const reads = holdReads();
    try {
      t.hub.wake(t.harness.organization.organizationId);
      await expect.poll(reads.held, { timeout: 5_000 }).toBe(1);
      const holder = reads.by[0];
      const queued = persons.findIndex((p) => t.harness.people[p].id !== holder);
      const queuedActor = t.harness.people[persons[queued] as "reviewer"].id;
      await streams[queued]?.close();
      await sleep(300);
      reads.releaseAll();
      await sleep(1_000);
      expect(reads.by.filter((actor) => actor === queuedActor)).toEqual([]);
    } finally {
      reads.restore();
      for (const s of streams) await s.close();
    }
  });

  it("covers every wake that lands while a stream waits for its turn with one read", async () => {
    const streams = await twoStreams();
    const reads = holdReads();
    try {
      const organizationId = t.harness.organization.organizationId;
      t.hub.wake(organizationId);
      await expect.poll(reads.held, { timeout: 5_000 }).toBe(1);
      const first = reads.by[0];
      for (let i = 0; i < 9; i++) t.hub.wake(organizationId);
      reads.releaseAll();
      await sleep(1_000);
      expect(reads.by.filter((actor) => actor !== first)).toHaveLength(1);
    } finally {
      reads.restore();
      for (const s of streams) await s.close();
    }
  });
});
