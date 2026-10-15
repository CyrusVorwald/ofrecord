import type { QueryFilter } from "@ofrecord/schemas/query";
import { describe, expect, it } from "vitest";
import type { View } from "./case-list";
import { memoryStep } from "./filter-memory";

const active: View = { id: "active", name: "Active", search: { final_state: "active" } };
const big: QueryFilter = { field: "attribute:a1", op: "more_than", value: 10 };
const mine: QueryFilter = {
  and: [{ field: "state", op: "any_of", value: ["active"] }, big],
};
const arriving = { arriving: true, chosen: false };
const chosen = { arriving: false, chosen: true };

describe("a reader's last filter of a list", () => {
  it("comes back when they arrive at the View's plain address, once", () => {
    expect(memoryStep({ view: "active", final_state: "active" }, active, mine, arriving)).toEqual({
      kind: "restore",
      search: { view: "active", final_state: "active", filter: big },
    });
    expect(
      memoryStep({ view: "active", final_state: "active" }, active, mine, {
        arriving: false,
        chosen: false,
      }),
    ).toEqual({ kind: "none" });
  });

  it("is the filter they choose, and the View's own forgets it", () => {
    expect(
      memoryStep({ view: "active", final_state: "active", filter: big }, active, null, chosen),
    ).toEqual({ kind: "remember", filter: mine });
    expect(memoryStep({ view: "active", final_state: "active" }, active, mine, chosen)).toEqual({
      kind: "remember",
      filter: null,
    });
    // The same filter in another key order, as the database returns it, is not remembered again.
    const stored = {
      and: [{ op: "any_of", field: "state", value: ["active"] }, big],
    } as unknown as QueryFilter;
    expect(
      memoryStep({ view: "active", final_state: "active", filter: big }, active, stored, chosen),
    ).toEqual({ kind: "none" });
  });

  it("leaves a link that names a search or an instant as it is", () => {
    for (const named of [{ q: "acme" }, { as_of: "2026-10-01T00:00:00.000Z" }])
      expect(
        memoryStep({ view: "active", final_state: "active", ...named }, active, mine, arriving),
      ).toEqual({ kind: "none" });
    expect(memoryStep({ view: "active", final_state: "rejected" }, active, null, arriving)).toEqual(
      {
        kind: "none",
      },
    );
  });

  it("changes nothing shown when it changed on another page of theirs", () => {
    expect(
      memoryStep({ view: "active", final_state: "rejected" }, active, mine, {
        arriving: false,
        chosen: false,
      }),
    ).toEqual({ kind: "none" });
  });

  it("remembers that every filter was cleared from a View, and brings that back", () => {
    expect(memoryStep({ view: "active" }, active, null, chosen)).toEqual({
      kind: "remember",
      filter: { and: [] },
    });
    expect(
      memoryStep({ view: "active", final_state: "active" }, active, { and: [] }, arriving),
    ).toEqual({ kind: "restore", search: { view: "active" } });
  });
});
