import { describe, expect, it } from "vitest";
import { listDefaults } from "@/lib/case-list";
import { drillRows } from "./drill-rows";

describe("a drilled mark's rows from its subject's list", () => {
  it("reads a drill's decisions on the cases the list keeps, its finished window too", () => {
    const drill = { field: "requirement", op: "any_of" as const, value: ["budget"] };
    const read = drillRows("p", {}, { ...listDefaults, finished: "none" })(
      "decisions",
      drill,
      "2026-10-15T00:00:00Z",
    );
    expect(read.queryKey.at(-1)).toMatchObject({
      filter: {
        and: [
          {
            field: "case",
            op: "matches",
            value: { field: "state", op: "any_of", value: ["active"] },
          },
          drill,
        ],
      },
    });
  });
});
