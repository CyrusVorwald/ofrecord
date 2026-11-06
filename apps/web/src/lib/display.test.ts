import type { ViewRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { listDefaults, type View } from "./case-list";
import { displays, shownDisplay } from "./display";

const saved: View = {
  id: "0190a000-0000-7000-8000-00000000e001",
  name: "Mine",
  search: {},
  row: {
    definition: { ...listDefaults, group: "process", sort: "created" },
  } as unknown as ViewRow,
};
const preference = (display: Record<string, unknown>) => ({
  view_key: `view:${saved.id}`,
  display,
  filter: null,
  insight: null,
  updated_at: "2026-10-15T00:00:00.000Z",
});

describe("a reader's display over a View's", () => {
  it("is the View's for everyone until the reader changes theirs, and says when theirs differs", () => {
    expect(displays(saved, undefined)).toMatchObject({ differs: false, own: { group: "process" } });
    const own = displays(saved, preference({ group: "stage" }));
    expect(own).toMatchObject({
      differs: true,
      base: { group: "process" },
      own: { group: "stage", sort: "created" },
    });
  });

  it("is read with an address's display over the reader's, as a shared link shows", () => {
    const items = [preference({ group: "stage" })];
    expect(shownDisplay({ group: "timeliness" }, saved, { items }).group).toBe("timeliness");
    expect(shownDisplay({}, saved, { items }).group).toBe("stage");
    expect(shownDisplay({}, { id: "active", name: "Active", search: {} }, undefined)).toEqual(
      listDefaults,
    );
  });
});
