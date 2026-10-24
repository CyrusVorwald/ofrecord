import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs } from "./testing/session.ts";

/**
 * `case_context`, the Case's context in one shape (docs/data-model.md, Context): read under each
 * base table's own row policies, never the view owner's, and only by the application role.
 */
describe.skipIf(!databaseUrl())("the case_context view", () => {
  let client: Client;
  let fx: Fixture;

  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  it("reads as the session, behind a security barrier", async () => {
    const { rows } = await client.query<{ reloptions: string[] }>(
      "SELECT reloptions FROM pg_class WHERE oid = 'public.case_context'::regclass",
    );
    expect(rows[0]?.reloptions).toEqual(
      expect.arrayContaining(["security_invoker=true", "security_barrier=true"]),
    );
    const grants = await client.query<{ privilege_type: string }>(
      "SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name = 'case_context' AND grantee = 'ofrecord_app'",
    );
    expect(grants.rows.map((g) => g.privilege_type)).toEqual(["SELECT"]);
  });

  it("shows A's Admin the Teams thread and the Meeting on A's Case, and nothing of B", async () => {
    const seen = await actingAs(client, fx.A.admin).rows<{
      origin: string;
      organization_id: string;
    }>("SELECT origin, organization_id FROM case_context");
    expect(new Set(seen.map((r) => r.origin))).toEqual(new Set(["context_item", "meeting"]));
    expect(seen.every((r) => r.organization_id === fx.A.id)).toBe(true);
    const ofB = await actingAs(client, fx.B.admin).rows<{ organization_id: string }>(
      "SELECT organization_id FROM case_context",
    );
    expect(ofB.some((r) => r.organization_id === fx.A.id)).toBe(false);
  });
});
