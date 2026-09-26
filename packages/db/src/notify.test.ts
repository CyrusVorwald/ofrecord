import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listen } from "./notify.ts";
import { databaseUrl } from "./testing/connect.ts";

/** Polls `check` until it answers true or `ms` pass; whether it last answered true. */
const waitFor = async (check: () => boolean | Promise<boolean>, ms = 10_000) => {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() >= until) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

describe.skipIf(!databaseUrl())("listen", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl() });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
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
    let pid: number | undefined;
    const up = async () => {
      pid = await connected();
      return pid !== undefined;
    };
    expect(await waitFor(up)).toBe(true);
    // LISTEN takes effect a moment after the connection shows up.
    await new Promise((r) => setTimeout(r, 200));
    await client.query("SELECT pg_notify('ofrecord_test', 'one')");
    expect(await waitFor(() => seen.includes("one"))).toBe(true);

    await client.query("SELECT pg_terminate_backend($1)", [pid]);
    const replaced = async () => {
      const again = await connected();
      return again !== undefined && again !== pid;
    };
    expect(await waitFor(replaced, 20_000)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    await client.query("SELECT pg_notify('ofrecord_test', 'two')");
    expect(await waitFor(() => seen.includes("two"))).toBe(true);
    expect(errors.length).toBeGreaterThan(0);

    await listener.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(await connected()).toBeUndefined();
  });
});
