import { readdirSync, readFileSync } from "node:fs";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";

/**
 * The migration that requires a Party's Name (wave 7, OR-9; review S7), run on Organizations made
 * before it, as the fixture's are: each built-in Party's Name becomes required, and no other
 * attribute's setting moves.
 */
describe.skipIf(!databaseUrl())("a Party's name, required by migration", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  /** The data part of the migration that holds it, as it runs. */
  const statement = () => {
    const dir = new URL("../migrations/", import.meta.url);
    const file = readdirSync(dir).find((f) =>
      readFileSync(new URL(f, dir), "utf8").includes("-- A Party is named"),
    );
    if (!file) throw new Error("No migration requires a Party's name.");
    const text = readFileSync(new URL(file, dir), "utf8");
    return text.slice(text.indexOf("-- A Party is named"));
  };

  it("requires each built-in Party's Name and leaves every other attribute as it was", async () => {
    const required = async () =>
      (
        await client.query<{ id: string; is_required: boolean }>(
          "SELECT id, is_required FROM attributes ORDER BY id",
        )
      ).rows;
    // As the migration runs: the owner, past row security, in a transaction rolled back after.
    await client.query("BEGIN");
    try {
      for (const table of ["attributes", "objects"])
        await client.query(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`);
      const before = await required();
      expect(before.find((a) => a.id === fx.A.partyNameAttributeId)?.is_required).toBe(false);
      await client.query(statement());
      const after = await required();
      const parties = new Set([fx.A.partyNameAttributeId, fx.B.partyNameAttributeId]);
      expect(after.filter((a) => parties.has(a.id)).every((a) => a.is_required)).toBe(true);
      expect(after.filter((a) => !parties.has(a.id))).toEqual(
        before.filter((a) => !parties.has(a.id)),
      );
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
