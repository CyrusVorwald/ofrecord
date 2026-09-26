import { commands } from "@ofrecord/db/schema";
import { historyCommands } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";

/**
 * `case_history.command` is checked twice: by the column's own list in the database schema, which
 * imports no workspace package, and by the history entry's schema. The two lists must not drift.
 */
describe("history commands", () => {
  it("are the same list in the database schema and the history entry's schema", () => {
    expect([...historyCommands]).toEqual([...commands]);
  });
});
