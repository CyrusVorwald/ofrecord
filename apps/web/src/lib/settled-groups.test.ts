import { describe, expect, it } from "vitest";
import { nothingShown, type OptionGroup, settledGroups } from "./settled-groups";

const id = (s: string) => s;
const keys = (groups: OptionGroup<string>[]) => groups.map((g) => [g.name, g.items]);

describe("settledGroups", () => {
  it("shows the groups as they are while nothing was shown yet", () => {
    const groups = [
      { key: "a", name: "A", items: ["a1", "a2"] },
      { key: "b", name: "B", items: ["b1"] },
    ];
    expect(keys(settledGroups(groups, nothingShown(), id))).toEqual([
      ["A", ["a1", "a2"]],
      ["B", ["b1"]],
    ]);
  });

  it("appends what is read after the menu opened below everything shown, under its group's name", () => {
    const shown = nothingShown();
    settledGroups([{ key: "fields", name: "Vendor", items: ["vendor"] }], shown, id);
    // The parties arrive, as a group placed above the fields, and a role inside a shown group.
    const later = [
      { key: "waiting", name: "Waiting on", items: ["me", "Finance role"] },
      { key: "party", name: "Party", items: ["Vendor & Co"] },
      { key: "fields", name: "Vendor", items: ["vendor"] },
    ];
    expect(keys(settledGroups(later, shown, id))).toEqual([
      ["Vendor", ["vendor"]],
      ["Waiting on", ["me", "Finance role"]],
      ["Party", ["Vendor & Co"]],
    ]);
    // A third read appends below the second's, and what is no longer offered leaves its place.
    const third = [
      { key: "waiting", name: "Waiting on", items: ["me", "Legal role"] },
      { key: "fields", name: "Vendor", items: ["vendor"] },
    ];
    expect(keys(settledGroups(third, shown, id))).toEqual([
      ["Vendor", ["vendor"]],
      ["Waiting on", ["me"]],
      ["Waiting on", ["Legal role"]],
    ]);
  });
});
