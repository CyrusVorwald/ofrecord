import { describe, expect, it } from "vitest";
import { e2eDatabase, e2eUrlOf } from "./e2e-database.ts";

const slot = "postgres://u:p@localhost:5432/ofrecord_w7_eow_f";
const own = "postgres://u:p@localhost:5432/ofrecord_w7_eow_f_e2e";

describe("the browser tests' database, made again per run (final review §5)", () => {
  it("is named beside the slot's own database, as ci:local names it", () => {
    expect(e2eUrlOf(slot)).toBe(own);
  });

  it("is made again only where it is this slot's own e2e database on this machine", () => {
    expect(e2eDatabase(own, { slotUrl: slot })).toEqual({
      name: "ofrecord_w7_eow_f_e2e",
      server: "postgres://u:p@localhost:5432/postgres",
    });
    expect(
      e2eDatabase(own.replace("localhost", "127.0.0.1"), {
        slotUrl: slot.replace("localhost", "127.0.0.1"),
      }),
    ).toMatchObject({ name: "ofrecord_w7_eow_f_e2e" });
    // Another slot's, exported in the shell, is not this run's to drop.
    expect(
      e2eDatabase("postgres://u:p@localhost:5432/ofrecord_w7_eow_e_e2e", { slotUrl: slot }),
    ).toBeUndefined();
    // The dev database itself, CI's run with no slot, another host, and the shared ones are left alone.
    expect(e2eDatabase(slot, { slotUrl: slot })).toBeUndefined();
    expect(
      e2eDatabase("postgres://u:p@127.0.0.1:5433/ofrecord", { slotUrl: undefined }),
    ).toBeUndefined();
    const remote = "postgres://u:p@db.example.com:5432/ofrecord_w7_eow_f";
    expect(e2eDatabase(e2eUrlOf(remote), { slotUrl: remote })).toBeUndefined();
    const tried = "postgres://u:p@localhost:5432/ofrecord_try";
    expect(e2eDatabase(e2eUrlOf(tried), { slotUrl: tried })).toBeUndefined();
    const shared = "postgres://u:p@localhost:5432/ofrecord_test_ab12";
    expect(e2eDatabase(e2eUrlOf(shared), { slotUrl: shared })).toBeUndefined();
    // Asked not to, it runs against the database as it is.
    expect(e2eDatabase(own, { slotUrl: slot, reset: "0" })).toBeUndefined();
  });
});
