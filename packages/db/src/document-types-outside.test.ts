import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectOwner, databaseUrl } from "./testing/connect.ts";

/**
 * A new document type is not offered to an outside participant until marked so (final review
 * ET-10, migration 0152): the column's default, as the migrations leave it, is false.
 */
describe.skipIf(!databaseUrl())("document types, as migrated", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connectOwner();
  });
  afterAll(async () => {
    await client?.end();
  });

  it("are inside only by default", async () => {
    const { rows } = await client.query<{ column_default: string | null; is_nullable: string }>(
      `SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'document_types' AND column_name = 'outside'`,
    );
    expect(rows).toEqual([{ column_default: "false", is_nullable: "NO" }]);
  });
});
