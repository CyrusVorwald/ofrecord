import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listen } from "./notify.ts";
import { databaseUrl } from "./testing/connect.ts";

const waitFor = async (check: () => boolean, ms = 10_000) => {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return check();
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
    const listener = listen(
      databaseUrl() as string,
      "ofrecord_test",
      (payload) => seen.push(payload),
      (error) => errors.push(error),
      { applicationName: name },
    );
    const connected = () =>
      client
        .query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE application_name = $1", [
          name,
        ])
        .then((r) => r.rows[0]?.pid);
    expect(await waitFor(() => false, 0)).toBe(false);
    let pid: number | undefined;
    for (let i = 0; i < 100 && !pid; i++) {
      pid = await connected();
      if (!pid) await new Promise((r) => setTimeout(r, 50));
    }
    expect(pid).toBeTruthy();
    // LISTEN takes effect a moment after the connection shows up.
    await new Promise((r) => setTimeout(r, 200));
    await client.query("SELECT pg_notify('ofrecord_test', 'one')");
    expect(await waitFor(() => seen.includes("one"))).toBe(true);

    await client.query("SELECT pg_terminate_backend($1)", [pid]);
    let again: number | undefined;
    for (let i = 0; i < 200 && (!again || again === pid); i++) {
      again = await connected();
      if (!again || again === pid) await new Promise((r) => setTimeout(r, 100));
    }
    expect(again).toBeTruthy();
    expect(again).not.toBe(pid);
    await new Promise((r) => setTimeout(r, 200));
    await client.query("SELECT pg_notify('ofrecord_test', 'two')");
    expect(await waitFor(() => seen.includes("two"))).toBe(true);
    expect(errors.length).toBeGreaterThan(0);

    await listener.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(await connected()).toBeUndefined();
  });
});
