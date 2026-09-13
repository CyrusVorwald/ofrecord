import { describe, expect, it } from "vitest";
import { createDb } from "./index.ts";

const url = process.env.DATABASE_URL;

describe.skipIf(!url)("database connection", () => {
  it("answers a trivial query", async () => {
    const { pool } = createDb(url as string);
    const result = await pool.query("select 1 as one");
    expect(result.rows[0]).toEqual({ one: 1 });
    await pool.end();
  });
});
