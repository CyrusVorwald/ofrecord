import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { ServiceError } from "@ofrecord/service";
import { describe, expect, it, onTestFinished } from "vitest";
import { createApp } from "./app.ts";
import { startingShift } from "./clock.ts";
import { loadProfile } from "./profile.ts";
import { loadDevProfile } from "./testing/app.ts";

/** The dev profile's app over a pool of its own, writing its access log to `lines`. */
async function appWith(limits: Parameters<typeof createDb>[1] = {}) {
  const profile = await loadDevProfile();
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, {
    ...testPoolLimits,
    ...limits,
  });
  const lines: string[] = [];
  const { app, drain } = createApp({
    profile,
    db,
    accessLog: (line) => lines.push(line),
    readiness: { pool, clock: () => ({ offsetMs: 12, checkedAt: new Date() }) },
  });
  return { app, drain, pool, lines, profile };
}

describe("the access log (X-N3)", () => {
  it("writes one line per request: its id, the route as registered, the status, and the time", async () => {
    const { app, lines, pool } = await appWith();
    onTestFinished(() => pool.end());
    const token = "A".repeat(43);
    const response = await app.request(`/email/${token}?secret=x`);
    await app.request("/api/v1/nothing-here");
    await app.request("/healthz");
    const [email, missing, ...rest] = lines.map((l) => JSON.parse(l));
    expect(rest).toEqual([]);
    expect(email).toMatchObject({ method: "GET", status: response.status });
    expect(email.request_id).toBe(response.headers.get("x-request-id"));
    expect(typeof email.ms).toBe("number");
    // The emailed link's token and the query never reach the log.
    expect(lines.join("\n")).not.toContain(token);
    expect(lines.join("\n")).not.toContain("secret");
    expect(email.route).toBe("/email/:link");
    expect(missing).toMatchObject({ route: "/api/*", status: 404 });
  });
});

describe.skipIf(!databaseUrl())("readiness and a busy database (X-S3)", () => {
  it("is ready while the database answers, and says how the clock compares", async () => {
    const { app, pool } = await appWith();
    try {
      const response = await app.request("/readyz");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ready: true,
        database: "ok",
        waiting: 0,
        clock_offset_ms: 12,
      });
    } finally {
      await pool.end();
    }
  });

  it("answers 503 draining once the process begins to stop, while /healthz still answers (A-5)", async () => {
    const { app, drain, pool } = await appWith();
    try {
      drain();
      const response = await app.request("/readyz");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ ready: false, draining: true });
      expect((await app.request("/healthz")).status).toBe(200);
    } finally {
      await pool.end();
    }
  });

  it("is not ready when every client waits behind a lock, though /healthz still answers", async () => {
    const { app, pool } = await appWith({ max: 2, connectionTimeoutMs: 5_000 });
    const held = [await pool.connect(), await pool.connect()];
    try {
      const started = Date.now();
      const response = await app.request("/readyz");
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ready: false, database: "slow", waiting: 1 });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect((await app.request("/healthz")).status).toBe(200);
    } finally {
      for (const client of held) client.release();
      await pool.end();
    }
  });

  it("answers a wait the pool cut short as 503 to try again, never a 500", async () => {
    const { app, pool } = await appWith();
    await pool.end();
    app.get("/test-busy", () => {
      throw Object.assign(new Error("Failed query"), { cause: { code: "55P03" } });
    });
    const response = await app.request("/test-busy");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toMatchObject({ error: { code: "unavailable" } });
  });

  it("sends Retry-After on a 503 only when the wait is known, never a guessed one", async () => {
    const { app, pool } = await appWith();
    await pool.end();
    app.get("/test-off", () => {
      throw new ServiceError("unavailable", "The assistant is unavailable in this deployment.");
    });
    app.get("/test-away", () => {
      throw new ServiceError("unavailable", "The source is away.", {}, { retryAfterMs: 19_200 });
    });
    const off = await app.request("/test-off");
    expect(off.status).toBe(503);
    expect(off.headers.get("retry-after")).toBeNull();
    const away = await app.request("/test-away");
    expect(away.status).toBe(503);
    expect(away.headers.get("retry-after")).toBe("20");
  });
});

describe("the dev profile's clock control", () => {
  it("shifts the clock the record follows, and refuses what is not a shift", async () => {
    const { app, profile, pool } = await appWith();
    await pool.end();
    const origin = new URL(profile.publicUrl).origin;
    const post = (shift: unknown) =>
      app.request("/dev-clock", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ shift }),
      });
    const shifted = await post("6h");
    expect(shifted.status).toBe(200);
    const body = (await shifted.json()) as { now: string; shift_ms: number };
    expect(body.shift_ms).toBe(6 * 3_600_000);
    expect(profile.ports.clock.now().getTime() - Date.now()).toBeGreaterThan(6 * 3_600_000 - 5_000);
    expect((await post("soon")).status).toBe(400);
    await post(0);
    expect(Math.abs(profile.ports.clock.now().getTime() - Date.now())).toBeLessThan(5_000);
  });

  it("starts shifted in the dev profile alone", async () => {
    expect(startingShift(undefined, false)).toBe(0);
    expect(startingShift("2d", true)).toBe(2 * 86_400_000);
    expect(() => startingShift("2d", false)).toThrow(/dev profile only/);
    await expect(
      loadProfile({ name: "dev", env: { OFRECORD_DEV_CLOCK_SHIFT: "nope" } }),
    ).rejects.toThrow(/not a clock shift/);
  });
});
