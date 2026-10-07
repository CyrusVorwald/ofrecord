import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listen } from "./notify.ts";
import { databaseUrl } from "./testing/connect.ts";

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
});
