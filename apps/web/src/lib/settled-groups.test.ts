import { describe, expect, it } from "vitest";
import { nothingShown, type OptionGroup, type Shown, settledGroups } from "./settled-groups";

const id = (s: string) => s;
const named = (groups: OptionGroup<string>[]) => groups.map((g) => [g.name, g.items]);

/** Each read in turn, as an open menu renders them, answering what each showed. */
function reads(...each: OptionGroup<string>[][]) {
  let shown: Shown = nothingShown();
  return each.map((groups) => {
    const settled = settledGroups(groups, shown, id);
    shown = settled.shown;
    return named(settled.groups);
  });
}

describe("settledGroups", () => {
  it("shows the groups as they are while nothing was shown yet", () => {
    const groups = [
      { key: "a", name: "A", items: ["a1", "a2"] },
      { key: "b", name: "B", items: ["b1"] },
    ];
    expect(reads(groups)).toEqual([
      [
        ["A", ["a1", "a2"]],
        ["B", ["b1"]],
      ],
    ]);
  });

  it("puts a group read later below every group shown, and an option read later at its group's end, one heading each", () => {
    const [, later] = reads(
      [
        { key: "waiting", name: "Waiting on", items: ["Me"] },
        { key: "fields", name: "Vendor", items: ["vendor"] },
      ],
      // The parties arrive as a group placed above the fields, and a role first in its group.
      [
        { key: "waiting", name: "Waiting on", items: ["Finance role", "Me"] },
        { key: "party", name: "Party", items: ["Vendor & Co"] },
        { key: "fields", name: "Vendor", items: ["vendor"] },
      ],
    );
    expect(later).toEqual([
      ["Waiting on", ["Me", "Finance role"]],
      ["Vendor", ["vendor"]],
      ["Party", ["Vendor & Co"]],
    ]);
  });

  it("lets an option no longer offered leave its place, and gives it a new one at the end if it comes back", () => {
    const group = (items: string[]) => [{ key: "g", name: "G", items }];
    expect(reads(group(["a", "b"]), group(["b"]), group(["a", "b"])).at(-1)).toEqual([
      ["G", ["b", "a"]],
    ]);
  });
});
