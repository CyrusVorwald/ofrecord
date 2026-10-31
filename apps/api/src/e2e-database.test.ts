import { describe, expect, it } from "vitest";
import { e2eDatabase } from "./e2e-database.ts";

describe("the browser tests' database, made again per run (final review §5)", () => {
  it("is a slot's own <db>_e2e alone, made again from the server's own database", () => {
    expect(e2eDatabase("postgres://u:p@localhost:5432/ofrecord_w7_eow_f_e2e")).toEqual({
      name: "ofrecord_w7_eow_f_e2e",
      server: "postgres://u:p@localhost:5432/postgres",
    });
    // CI's database, a worktree's dev database, and the shared default are left alone.
    expect(e2eDatabase("postgres://u:p@127.0.0.1:5433/ofrecord")).toBeUndefined();
    expect(e2eDatabase("postgres://u:p@localhost:5432/ofrecord_w7_eow_f")).toBeUndefined();
    expect(e2eDatabase("postgres://u:p@localhost:5432/ofrecord_test_ab12_e2e2")).toBeUndefined();
    expect(e2eDatabase(undefined)).toBeUndefined();
    // Asked not to, it runs against the database as it is.
    expect(e2eDatabase("postgres://u:p@localhost:5432/x_e2e", "0")).toBeUndefined();
  });
});
