import { describe, expect, it } from "vitest";
import { connectOwner, databaseUrl } from "./connect.ts";
import { takeOverlaps } from "./one-query.ts";

describe.skipIf(!databaseUrl())("watching for overlapping queries", () => {
  it("notices two queries sent at once on one client, and none sent in turn", async () => {
    const client = await connectOwner();
    try {
      takeOverlaps();
      await client.query("SELECT 1");
      await client.query("SELECT 2");
      expect(takeOverlaps()).toEqual([]);
      await Promise.all([client.query("SELECT 1"), client.query("SELECT 2")]);
      expect(takeOverlaps()).toHaveLength(1);
    } finally {
      await client.end();
    }
  });
});
