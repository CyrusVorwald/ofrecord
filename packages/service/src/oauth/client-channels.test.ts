import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";
import { register } from "./clients.ts";

/**
 * A client's channel is its stable identity (ADR 0013, section 9, Clients): rules name it, so a
 * client revoked and allowed again keeps it (wave 5 exploratory X-M2), and clients allowed at once
 * each get one of their own (X-N5).
 */
describe.skipIf(!hasDatabase())("a client's channel", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  // A loopback port does not tell clients apart (RFC 8252), so each test client has its own path.
  const clientNamed = (name: string, path: number) => {
    const r = register({ client_name: name, redirect_uris: [`http://127.0.0.1:43999/cb${path}`] });
    if (!r.ok) throw new Error("registration refused");
    return r.client.clientId;
  };
  const allow = (clientId: string) =>
    h.run<{ id: string; channel: string }>("allow-oauth-client", "admin", { client_id: clientId });

  it("is kept when the client is revoked and allowed again, so a rule written for it still binds", async () => {
    const clientId = clientNamed("Steady agent", 43999);
    const first = await allow(clientId);
    await h.run("revoke-oauth-client", "admin", { oauth_client_id: first.id });
    const again = await allow(clientId);
    expect(again.channel).toBe(first.channel);
    // Another client of the same name never takes it.
    const other = await allow(clientNamed("Steady agent", 43998));
    expect(other.channel).not.toBe(first.channel);
  });

  it("is one of their own for clients allowed at once, and one client allowed twice is told so", async () => {
    const ids = [44001, 44002, 44003].map((port) => clientNamed("Racing agent", port));
    const allowed = await Promise.all(ids.map(allow));
    expect(new Set(allowed.map((a) => a.channel)).size).toBe(3);
    const twice = await failure(allow(ids[0] as string));
    expect(twice.message).toBe("This client is already allowed.");
  });
});
