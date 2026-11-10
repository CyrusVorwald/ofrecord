import { describe, expect, it } from "vitest";
import { written } from "../inputs.ts";
import { COMMENT_MAX } from "../limits.ts";
import { discardDraft } from "./drafts.ts";

const problems = (r: { error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  r.error?.issues.map((i) => ({ path: i.path.join("."), message: i.message })) ?? [];

describe("discarding a draft", () => {
  const draft_id = "0190a000-0000-7000-8000-000000000001";

  it("takes a reason as long as a comment's, in the product's words past it (quality A-9)", () => {
    const at = (reason: string) => discardDraft.input.safeParse({ draft_id, reason });
    expect(at("x".repeat(COMMENT_MAX)).success).toBe(true);
    const long = "x".repeat(COMMENT_MAX + 1);
    expect(problems(at(long))).toEqual(
      problems(written(COMMENT_MAX, "reason").safeParse(long)).map((p) => ({
        ...p,
        path: "reason",
      })),
    );
    expect(discardDraft.input.safeParse({ draft_id }).success).toBe(true);
  });
});
