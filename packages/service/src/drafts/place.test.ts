import { contracts } from "@ofrecord/schemas/contracts/index";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { placelessFields, subjectTables } from "./place.ts";

/**
 * Every write's subject is placed (wave 5 static review A1): a field that names a row is either one
 * the gateway reads the Project of, or one declared to name nothing a Project owns, so a new
 * operation cannot slip past a Project's rules and modes by naming its subject another way.
 */
describe("where an act is", () => {
  it("knows, for every id a write takes, whether it names a Project-owned row", () => {
    const unplaced: string[] = [];
    for (const op of contracts) {
      if (op.kind === "read") continue;
      const shape = (op.input as z.ZodObject).shape as Record<string, unknown>;
      for (const field of Object.keys(shape))
        if (/_id$/.test(field) && !(field in subjectTables) && !placelessFields.has(field))
          unplaced.push(`${op.name}.${field}`);
    }
    expect(unplaced).toEqual([]);
  });
});
