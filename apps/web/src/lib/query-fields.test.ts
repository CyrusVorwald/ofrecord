import { describe, expect, it } from "vitest";
import { attributeRow } from "@/testing/stories";
import { attributeField, type ListField, partNames, withoutBuiltInName } from "./query-fields";
import type { Attribute } from "./tables";

const builtIn = { key: "title", name: "Name" } as ListField;
const created = { key: "created", name: "Created" } as ListField;

describe("a records list's filter fields", () => {
  it("lists one Name for a Party: the attribute, not the built-in name too", () => {
    const name = attributeRow(1, "name", "text", {}, { name: "Name" });
    const fields = [builtIn, created, { key: `attribute:${name.id}`, name: "Name" } as ListField];
    expect(withoutBuiltInName(fields, [name], null).filter((f) => f.name === "Name")).toHaveLength(
      1,
    );
    expect(withoutBuiltInName(fields, [name], null).map((f) => f.key)).not.toContain("title");
  });

  it("keeps the built-in Name where no attribute names a record", () => {
    const amount = attributeRow(2, "amount", "currency");
    expect(withoutBuiltInName([builtIn, created], [amount], null)).toEqual([builtIn, created]);
  });

  it("keeps the built-in Name where a reference names each record, as a Subaward's Subrecipient does", () => {
    const party = attributeRow(3, "party", "record_reference");
    const code = attributeRow(4, "code", "text");
    expect(withoutBuiltInName([builtIn], [party, code], null)).toEqual([builtIn]);
    expect(withoutBuiltInName([builtIn], [party, code], party.id)).toEqual([builtIn]);
    expect(withoutBuiltInName([builtIn], [party, code], code.id)).toEqual([]);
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

describe("the names of a process's parts", () => {
  const part = (id: string, name: string) => ({ id, name });
  it("names each id once, by the first definition to name it, for its own kind alone", () => {
    const first = {
      stages: [part("review", "Review"), part("shared", "A stage")],
      requirements: [part("shared", "A requirement")],
      milestones: [part("done", "Done")],
    };
    const second = { stages: [part("review", "Second look")], requirements: [] };
    expect([...partNames([first, second], "stages")]).toEqual([
      ["review", "Review"],
      ["shared", "A stage"],
    ]);
    // A stage and a requirement sharing an id keep their own names.
    expect(partNames([first, second], "requirements").get("shared")).toBe("A requirement");
    expect([...partNames([first, second], "milestones")]).toEqual([["done", "Done"]]);
  });
});
