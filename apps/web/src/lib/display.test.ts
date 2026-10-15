import type { ViewRow } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { listDefaults, type View } from "./case-list";
import { displays, shownDisplay } from "./display";
import { attributeField } from "./query-fields";
import type { Attribute } from "./tables";

const saved: View = {
  id: "0190a000-0000-7000-8000-00000000e001",
  name: "Mine",
  search: {},
  row: {
    definition: { filters: {}, ...listDefaults, group: "process", sort: "created" },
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

describe("an Attribute as a field of the filter", () => {
  const attribute = (fields: Partial<Attribute>) =>
    ({
      id: "a1",
      name: "Category",
      type: "select",
      is_multi_value: false,
      archived_at: null,
      config: {},
      ...fields,
    }) as Attribute;

  it("holds what its type holds, its options by label, and none for an address or one archived", () => {
    expect(
      attributeField(attribute({ config: { options: [{ id: "o1", label: "Equipment" }] } })),
    ).toMatchObject({
      key: "attribute:a1",
      kind: "choice",
      many: false,
      options: [{ id: "o1", label: "Equipment" }],
    });
    expect(attributeField(attribute({ type: "currency" }))).toMatchObject({ kind: "number" });
    expect(attributeField(attribute({ type: "location" }))).toBeNull();
    expect(attributeField(attribute({ archived_at: "2026-10-01T00:00:00Z" }))).toBeNull();
  });
});
