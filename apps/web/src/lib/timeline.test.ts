import { describe, expect, it } from "vitest";
import { historyEntry, comment as storyComment } from "@/testing/stories";
import { type TimelineItem, timeline } from "./timeline";

const entry = (id: string, at: string) =>
  historyEntry({ id, occurred_at: `2026-09-26T${at}:00.000Z` });
const comment = (id: string, at: string, parent: string | null = null) => ({
  ...storyComment(1),
  id,
  parent_comment_id: parent,
  created_at: `2026-09-26T${at}:00.000Z`,
});
const shape = (items: TimelineItem[]) =>
  items.map((i) =>
    i.kind === "entry" ? i.entry.id : [i.comment.id, ...i.replies.map((r) => r.id)].join("+"),
  );

describe("the History feed", () => {
  const entries = [entry("e1", "09:00"), entry("e2", "10:00")];

  it("interleaves comments with the entries by instant, an entry first on a tie", () => {
    const comments = [comment("c1", "08:00"), comment("c2", "10:00"), comment("c3", "11:00")];
    expect(shape(timeline(entries, comments, true))).toEqual(["c1", "e1", "e2", "c2", "c3"]);
  });

  it("holds back a comment later than the last entry read until the history is read to its end", () => {
    const comments = [comment("c1", "09:30"), comment("c2", "11:00")];
    expect(shape(timeline(entries, comments, false))).toEqual(["e1", "c1", "e2"]);
    expect(shape(timeline(entries, comments, false, "c2"))).toEqual(["e1", "c1", "e2", "c2"]);
    expect(shape(timeline([], comments, false))).toEqual([]);
    expect(shape(timeline([], comments, true))).toEqual(["c1", "c2"]);
  });

  it("puts each reply under its comment, a reply to a reply under the first, and an orphan alone", () => {
    const comments = [
      comment("c1", "09:30"),
      comment("r1", "09:40", "c1"),
      comment("r2", "11:00", "r1"),
      comment("o1", "09:50", "gone"),
    ];
    expect(shape(timeline(entries, comments, false))).toEqual(["e1", "c1+r1+r2", "o1", "e2"]);
  });
});
