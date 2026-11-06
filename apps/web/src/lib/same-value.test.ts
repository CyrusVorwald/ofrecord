import { describe, expect, it } from "vitest";
import { sameValue } from "./same-value";

describe("sameValue", () => {
  it("compares whatever order the keys were written in, at every depth", () => {
    const a = { name: "Purchase", requirements: [{ id: "budget", kind: "approval" }] };
    const b = JSON.parse('{"requirements":[{"kind":"approval","id":"budget"}],"name":"Purchase"}');
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(sameValue(a, b)).toBe(true);
    expect(sameValue(a, { ...a, description: "Why" })).toBe(false);
  });

  it("keeps an array's order", () => {
    expect(sameValue({ requirements: [1, 2] }, { requirements: [2, 1] })).toBe(false);
  });

  it("takes a key set to undefined as one left out, as a saved value has none", () => {
    expect(sameValue({ name: "A", description: undefined }, { name: "A" })).toBe(true);
  });

  it("takes undefined alone or in an array as null, as JSON writes it, both being empty", () => {
    expect(sameValue(undefined, null)).toBe(true);
    expect(sameValue([undefined], [null])).toBe(true);
    expect(sameValue({ name: null }, { name: undefined })).toBe(false);
    expect(sameValue(null, "")).toBe(false);
  });

  it("compares a page by what it holds, whatever the key order", () => {
    const page = {
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p" }, content: [{ type: "text", text: "A" }] }],
    };
    const read = JSON.parse(
      '{"content":[{"content":[{"text":"A","type":"text"}],"attrs":{"id":"p"},"type":"paragraph"}],"type":"doc"}',
    );
    expect(sameValue(page, read)).toBe(true);
    expect(sameValue(page, { type: "doc", content: [] })).toBe(false);
  });
});
