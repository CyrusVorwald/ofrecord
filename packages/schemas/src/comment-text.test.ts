import { describe, expect, it } from "vitest";
import { mentionMarkdown, threads } from "./comment-text.ts";

const ID = "0190a000-0000-7000-8000-0000000000a1";

describe("a mention's stored form", () => {
  it("names the Actor by id under the mention scheme", () => {
    expect(mentionMarkdown("Ada Approver", ID)).toBe(`@[Ada Approver](actor:${ID})`);
  });

  it("escapes the label's markdown characters, so a name reads as typed", () => {
    expect(mentionMarkdown("Ada [QA] *Lead* (x) a_b \\", ID)).toBe(
      `@[Ada \\[QA\\] \\*Lead\\* (x) a\\_b \\\\](actor:${ID})`,
    );
  });
});

describe("threads", () => {
  it("puts each reply under its thread's first comment, and an orphan alone", () => {
    const c = (id: string, parent: string | null = null) => ({ id, parent_comment_id: parent });
    const shape = threads([c("c1"), c("r1", "c1"), c("r2", "r1"), c("o1", "gone"), c("c2")]).map(
      (t) => [t.comment.id, ...t.replies.map((r) => r.id)].join("+"),
    );
    expect(shape).toEqual(["c1+r1+r2", "o1", "c2"]);
  });
});
