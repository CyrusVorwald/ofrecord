import type { CaseDetail } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { requirementOf, storyCase } from "@/testing/stories";
import { codeToSet, generatedCode } from "./access-codes";

describe("generatedCode", () => {
  it("draws eight characters from an alphabet with no look-alikes", () => {
    const code = generatedCode((n) => Uint32Array.from({ length: n }, (_, i) => i * 7));
    expect(code).toHaveLength(8);
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]+$/);
    expect(generatedCode()).not.toMatch(/[01ILO]/);
  });
});

describe("codeToSet", () => {
  const DANA = "0190a000-0000-7000-8000-0000000000d1";
  const withCode = (state: "unset" | "set", may_set: boolean): CaseDetail => {
    const detail = storyCase({
      access_codes: [
        {
          actor_id: DANA,
          name: "Dana Reyes",
          state,
          set_by_name: null,
          set_at: null,
          waiting: false,
          may_set,
        },
      ],
    });
    const asked = requirementOf(detail, "documents", { waitingOn: [DANA] });
    return {
      ...detail,
      evaluation: {
        ...detail.evaluation,
        requirements: detail.evaluation.requirements.map((r) => (r.id === asked.id ? asked : r)),
      },
    };
  };

  it("lands a case just started on the requirement asking someone whose code the reader may set", () => {
    expect(codeToSet(withCode("unset", true))).toBe("documents");
    expect(codeToSet(withCode("set", true))).toBeUndefined();
    expect(codeToSet(withCode("unset", false))).toBeUndefined();
  });
});
