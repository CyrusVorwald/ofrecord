import { describe, expect, it } from "vitest";
import { writeWeight } from "./many-values.ts";
import type { AttributeDef } from "./values.ts";

const attribute = (slug: string, multi = false): AttributeDef => ({
  id: `${slug}-id`,
  object_id: "o",
  process_id: null,
  slug,
  name: slug,
  type: "text",
  is_required: false,
  is_unique: false,
  is_multi_value: multi,
  is_builtin: false,
  default_value: null,
  config: {},
  archived_at: null,
});

// What an import weighs against IMPORT_CELLS_MAX is what setManyValues would write (eow-b review
// R2-S2, N1): each value inserted, each element of a multi-value cell among them, and each closed.
describe("the weight of a write", () => {
  const attributes = [attribute("code"), attribute("tags", true)];
  it("counts each value a new Record adds, each element of a multi-value cell, and no blank", async () => {
    expect(
      await writeWeight(attributes, [
        { record_id: "r1", values: { code: "A", tags: ["x", "y", "z"] }, current: null },
        { record_id: "r2", values: { code: "", tags: [] }, current: null },
      ]),
    ).toEqual({ added: 4, replaced: 0 });
  });

  it("counts a value replaced twice, a value cleared once, and a value left as it is not at all", async () => {
    const current = { code: "A", tags: ["x"] };
    expect(
      await writeWeight(attributes, [
        { record_id: "r1", values: { code: "A", tags: ["x"] }, current },
        { record_id: "r2", values: { code: "B" }, current },
        { record_id: "r3", values: { code: "" }, current },
        { record_id: "r4", values: { tags: ["x", "y"] }, current: { code: null, tags: [] } },
      ]),
    ).toEqual({ added: 3, replaced: 2 });
  });
});
