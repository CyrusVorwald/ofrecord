import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ListenerSilent, listen } from "./notify.ts";
import { databaseUrl } from "./testing/connect.ts";
import { startProxy } from "./testing/proxy.ts";

describe.skipIf(!databaseUrl())("listen", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl() });
    await client.connect();
  });
  afterAll(async () => {
    await client?.end();
  });

  it("delivers notifications, survives its connection being ended, and stops on close", async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const name = `ofrecord-listen-test-${process.pid}`;
    const listener = listen({
      connectionString: databaseUrl() as string,
      channel: "ofrecord_test",
      onMessage: (payload) => seen.push(payload),
      onError: (error) => errors.push(error),
      applicationName: name,
    });
    const connected = () =>
      client
        .query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE application_name = $1", [
          name,
        ])
        .then((r) => r.rows[0]?.pid);
    const pid = await expect.poll(connected, { timeout: 10_000 }).toBeDefined().then(connected);
    // LISTEN takes effect a moment after the connection shows up, so each poll notifies again.
    const delivered = (payload: string) => async () => {
      await client.query("SELECT pg_notify('ofrecord_test', $1)", [payload]);
      return seen;
    };
    await expect.poll(delivered("one"), { timeout: 10_000 }).toContain("one");

    await client.query("SELECT pg_terminate_backend($1)", [pid]);
    await expect
      .poll(connected, { timeout: 20_000 })
      .toSatisfy((again) => again !== undefined && again !== pid);
    await expect.poll(delivered("two"), { timeout: 10_000 }).toContain("two");
    expect(errors.length).toBeGreaterThan(0);

    await listener.close();
    await expect.poll(connected).toBeUndefined();
  });

  /** Quality sweep (db B-5): a consumer that threw inside pg's socket handler ended the process. */
  it("hands a throwing consumer's error to onError and keeps delivering", async () => {
    const seen: string[] = [];
    const errors: unknown[] = [];
    const listener = listen({
      connectionString: databaseUrl() as string,
      channel: "ofrecord_test_throws",
      onMessage: (payload) => {
        seen.push(payload);
        if (payload === "first") throw new Error("the consumer failed");
      },
      onError: (error) => errors.push(error),
    });
    try {
      const notify = (payload: string) => async () => {
        await client.query("SELECT pg_notify('ofrecord_test_throws', $1)", [payload]);
        return seen;
      };
      await expect.poll(notify("first"), { timeout: 10_000 }).toContain("first");
      await expect.poll(notify("second"), { timeout: 10_000 }).toContain("second");
      expect(errors).toContainEqual(new Error("the consumer failed"));
    } finally {
      await listener.close();
    }
  });

  /**
   * Runtime R3-5: a connection dropped without a reset went unnoticed for the OS's two hours of
   * keep-alive, and every stream fell back to its 60 s poll with nothing logged.
   */
  it("notices a connection gone silent, reconnects, catches up, and delivers again", async () => {
    const proxy = await startProxy(databaseUrl() as string);
    const happened: string[] = [];
    const seen: string[] = [];
    const listener = listen({
      connectionString: proxy.url,
      channel: "ofrecord_test_silent",
      onMessage: (payload) => {
        seen.push(payload);
        happened.push(`message ${payload}`);
      },
      onError: (error) => happened.push(error instanceof ListenerSilent ? "silent" : "error"),
      onReconnect: () => happened.push("reconnected"),
      probeMs: 200,
      answerMs: 300,
    });
    const notify = (payload: string) => async () => {
      await client.query("SELECT pg_notify('ofrecord_test_silent', $1)", [payload]);
      return seen;
    };
    try {
      await expect.poll(notify("before"), { timeout: 10_000 }).toContain("before");
      proxy.pause();
      await expect.poll(() => happened, { timeout: 5_000 }).toContain("silent");
      await expect.poll(() => happened, { timeout: 10_000 }).toContain("reconnected");
      await expect.poll(notify("after"), { timeout: 10_000 }).toContain("after");
      const order = ["silent", "reconnected", "message after"].map((e) => happened.indexOf(e));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    } finally {
      await listener.close();
      await proxy.close();
    }
  });

  it("tells the caller once each time it listens again after its connection was ended", async () => {
    const name = `ofrecord-listen-again-${process.pid}`;
    let reconnects = 0;
    const listener = listen({
      connectionString: databaseUrl() as string,
      channel: "ofrecord_test_again",
      onMessage: () => {},
      onReconnect: () => {
        reconnects += 1;
      },
      applicationName: name,
    });
    const pid = () =>
      client
        .query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE application_name = $1", [
          name,
        ])
        .then((r) => r.rows[0]?.pid);
    try {
      const first = await expect.poll(pid, { timeout: 10_000 }).toBeDefined().then(pid);
      expect(reconnects).toBe(0);
      await client.query("SELECT pg_terminate_backend($1)", [first]);
      await expect.poll(() => reconnects, { timeout: 20_000 }).toBe(1);
    } finally {
      await listener.close();
    }
  });

  /** Diff review of sub-lane 2: a close on a silent connection waited for an answer for ever. */
  it("closes at once on a connection gone silent", async () => {
    const proxy = await startProxy(databaseUrl() as string);
    const seen: string[] = [];
    const listener = listen({
      connectionString: proxy.url,
      channel: "ofrecord_test_close",
      onMessage: (payload) => seen.push(payload),
    });
    try {
      const notify = async () => {
        await client.query("SELECT pg_notify('ofrecord_test_close', 'up')");
        return seen;
      };
      await expect.poll(notify, { timeout: 10_000 }).toContain("up");
      proxy.pause();
      const started = performance.now();
      await listener.close();
      expect(performance.now() - started).toBeLessThan(3_000);
    } finally {
      await proxy.close();
    }
  });
});
