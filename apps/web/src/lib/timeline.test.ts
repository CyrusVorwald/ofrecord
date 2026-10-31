import type { HistoryEntryPublic } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { historyEntry, comment as storyComment } from "@/testing/stories";
import { type FeedItem, folded, type TimelineItem, timeline } from "./timeline";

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
    i.kind === "entry"
      ? i.entry.id
      : i.kind === "resolution"
        ? `${i.resolution.resolved ? "resolved" : "reopened"}:${i.resolution.comment_id}`
        : [i.comment.id, ...i.replies.map((r) => r.id)].join("+"),
  );

describe("the History feed", () => {
  const entries = [entry("e1", "09:00"), entry("e2", "10:00")];

  it("interleaves comments with the entries by instant, an entry first on a tie", () => {
    const comments = [comment("c1", "08:00"), comment("c2", "10:00"), comment("c3", "11:00")];
    expect(shape(timeline(entries, comments, true))).toEqual(["c1", "e1", "e2", "c2", "c3"]);
  });

  it("tells each resolve and reopen in its place in time, of a thread the feed holds (CMP-6)", () => {
    const act = (id: string, comment_id: string, resolved: boolean, at: string) => ({
      id,
      comment_id,
      resolved,
      actor_id: "a",
      created_at: `2026-09-26T${at}:00.000Z`,
    });
    const comments = [comment("c1", "08:00")];
    const acts = [act("x1", "c1", true, "09:30"), act("x2", "c1", false, "10:30")];
    expect(shape(timeline(entries, comments, true, undefined, acts))).toEqual([
      "c1",
      "e1",
      "resolved:c1",
      "e2",
      "reopened:c1",
    ]);
    // One later than the history read waits with the comments; one of a thread not held is left out.
    expect(shape(timeline(entries, comments, false, undefined, acts))).toEqual([
      "c1",
      "e1",
      "resolved:c1",
      "e2",
    ]);
    expect(shape(timeline(entries, [], true, undefined, acts))).toEqual(["e1", "e2"]);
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

describe("runs in the History feed", () => {
  const at = (minute: number) => `2026-09-26T09:${String(minute).padStart(2, "0")}:00.000Z`;
  const by = (id: string, minute: number, fields: Partial<HistoryEntryPublic> = {}) =>
    historyEntry({
      id,
      occurred_at: at(minute),
      actor_id: "riley",
      command: "add_evidence",
      ...fields,
    });
  const shapeOf = (items: FeedItem[]) =>
    items.map((i) =>
      i.kind === "run"
        ? i.entries.map((e) => e.id).join("+")
        : i.kind === "entry"
          ? i.entry.id
          : i.kind === "comment"
            ? i.comment.id
            : i.resolution.id,
    );

  it("folds one person's entries through one channel within five minutes into one run", () => {
    const items = timeline([by("e1", 0), by("e2", 3), by("e3", 7), by("e4", 20)], [], true);
    expect(shapeOf(folded(items))).toEqual(["e1+e2+e3", "e4"]);
  });

  it("starts a new run for another person, channel, delegator, a decision, or a comment between", () => {
    for (const other of [
      { actor_id: "rowan" },
      { channel: "api" as const },
      { on_behalf_of_actor_id: "sam" },
      { decision_id: "d1" },
    ])
      expect(shapeOf(folded(timeline([by("e1", 0), by("e2", 1, other)], [], true)))).toEqual([
        "e1",
        "e2",
      ]);
    const between = timeline([by("e1", 0), by("e2", 2)], [comment("c1", "09:01")], true);
    expect(shapeOf(folded(between))).toEqual(["e1", "c1", "e2"]);
  });

  it("never folds an act of weight: a decision, a waiver, a reassignment, a close, a reason, a Check gone past, or the System", () => {
    for (const weighty of [
      { command: "decide" as const },
      { command: "waive_requirement" as const, reason: "Covered by the master agreement." },
      { command: "reassign" as const },
      { command: "close_case" as const },
      { command: "add_requirement" as const },
      { reason: "The vendor asked." },
      { enforcement: "mandatory" as const },
      { channel: "system" as const },
      {
        command: "set_fact" as const,
        requirement_statuses_before: { legal: "satisfied" as const },
        requirement_statuses_after: { legal: "needs_reconfirmation" as const },
      },
    ])
      expect(
        shapeOf(folded(timeline([by("e1", 0), by("e2", 1, weighty), by("e3", 2)], [], true))),
      ).toEqual(["e1", "e2", "e3"]);
    const past = by("e2", 1, {
      check_overrides: [{} as NonNullable<HistoryEntryPublic["check_overrides"]>[number]],
    });
    expect(shapeOf(folded(timeline([by("e1", 0), past], [], true)))).toEqual(["e1", "e2"]);
  });

  it("folds at most ten entries into one run", () => {
    const many = Array.from({ length: 12 }, (_, i) => by(`e${i}`, 0));
    expect(
      folded(timeline(many, [], true)).map((i) => (i.kind === "run" ? i.entries.length : 1)),
    ).toEqual([10, 2]);
  });

  it("folds a set value that reopened nothing", () => {
    const set = by("e2", 1, { command: "set_fact" });
    expect(shapeOf(folded(timeline([by("e1", 0), set], [], true)))).toEqual(["e1+e2"]);
  });
});
