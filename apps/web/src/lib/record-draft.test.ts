import { describe, expect, it } from "vitest";
import type { ValueField } from "./intake";
import { keptIntake, keptText } from "./kept-intake";
import { changedKeys, fieldOrder } from "./record-draft";

const field = (slug: string, required = false): ValueField => ({
  slug,
  label: slug,
  type: "text",
  required,
});

describe("fieldOrder", () => {
  it("leads with the required and the naming attribute, in the order made, the rest after", () => {
    const fields = [field("kind"), field("name"), field("code", true), field("email")];
    const { lead, more } = fieldOrder(fields, "name");
    expect(lead.map((f) => f.slug)).toEqual(["name", "code"]);
    expect(more.map((f) => f.slug)).toEqual(["kind", "email"]);
  });

  it("leads with the first field where none is required and none names a record", () => {
    const { lead, more } = fieldOrder([field("a"), field("b")], undefined);
    expect(lead.map((f) => f.slug)).toEqual(["a"]);
    expect(more.map((f) => f.slug)).toEqual(["b"]);
  });
});

describe("New record's kept values", () => {
  it("come back from the server's unsent words as they were typed, an address and a choice among them", () => {
    const values = {
      name: "Ferncliff Housing Alliance",
      kind: { option_id: "organization" },
      address: { line1: "1 Main St", city: "Albany" },
      email: ["a@example.com"],
    };
    expect(keptIntake(keptText(values)).values).toEqual(values);
  });

  it("are nothing kept once the form is empty", () => {
    expect(keptText({})).toBe("");
    expect(keptIntake("").values).toEqual({});
  });
});

describe("changedKeys", () => {
  it("names the keys whose values differ, a value added or removed among them", () => {
    expect(changedKeys({ a: 1, b: [1], c: "x" }, { a: 1, b: [2], d: "y" }).sort()).toEqual([
      "b",
      "c",
      "d",
    ]);
  });
});
