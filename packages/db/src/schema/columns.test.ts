import { describe, expect, it } from "vitest";
import { nonEmptySubsetOf } from "./columns.ts";
import { drafts } from "./drafts.ts";

describe("a CHECK constraint's list of values", () => {
  it("refuses a value that could close its quote, as written into the migration (db A-2)", () => {
    expect(() => nonEmptySubsetOf(drafts.status, ["open", "x') or (true"])).toThrow(
      `"x') or (true" is not a value a CHECK list may hold.`,
    );
    expect(() => nonEmptySubsetOf(drafts.status, ["open", "sent"])).not.toThrow();
  });
});
