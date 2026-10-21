import { describe, expect, it } from "vitest";
import { attributeRow } from "@/testing/stories";
import { type ListField, withoutBuiltInName } from "./query-fields";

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
