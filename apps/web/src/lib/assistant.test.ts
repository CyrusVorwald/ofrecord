import { describe, expect, it } from "vitest";
import { type CitedSource, segmentsOf, sourceSearch, splitEvents, workedFor } from "./assistant";

describe("an answer's citations", () => {
  it("cuts the text at each span, numbering each cited run by its citation", () => {
    const text = "The quote is from Acme. Its total is 1,200.";
    expect(
      segmentsOf(text, [
        { start: 24, end: 43 },
        { start: 0, end: 23 },
      ]),
    ).toEqual([
      { text: "The quote is from Acme.", citation: 1 },
      { text: " ", citation: null },
      { text: "Its total is 1,200.", citation: 0 },
    ]);
  });

  it("leaves a span that overlaps another or falls outside the text uncited, never moved", () => {
    expect(
      segmentsOf("abcdef", [
        { start: 0, end: 4 },
        { start: 2, end: 5 },
        { start: 3, end: 99 },
      ]),
    ).toEqual([
      { text: "abcd", citation: 0 },
      { text: "ef", citation: null },
    ]);
    expect(segmentsOf("abc", [])).toEqual([{ text: "abc", citation: null }]);
  });
});

describe("the folded work log", () => {
  it("says how long the turn worked", () => {
    expect(workedFor(400)).toBe("Worked for under a second");
    expect(workedFor(1200)).toBe("Worked for 1 second");
    expect(workedFor(8000)).toBe("Worked for 8 seconds");
    expect(workedFor(300_000)).toBe("Worked for 5 minutes");
  });
});

describe("where a source opens", () => {
  const source = (kind: CitedSource["target_kind"], case_id: string | null): CitedSource => ({
    target_kind: kind,
    target_id: "x",
    target_version: null,
    target_block_id: null,
    hash: "0".repeat(64),
    label: "x",
    case_id,
    project_id: "p",
    outside_author: null,
    standing: "current",
    newer_label: null,
  });
  it("opens history and evidence on their tabs, the rest on the case, and nothing of no case", () => {
    expect(sourceSearch(source("case_history", "c"))).toEqual({ tab: "history" });
    expect(sourceSearch(source("evidence", "c"))).toEqual({ tab: "evidence" });
    expect(sourceSearch(source("decision", "c"))).toEqual({});
    expect(sourceSearch(source("policy_version", null))).toBeNull();
  });
});

describe("a followed turn's events", () => {
  it("reads whole events and keeps what is left of the next for the next read", () => {
    const sent =
      'event: text\ndata: {"delta":"The "}\n\nevent: text\ndata: {"delta":"quote"}\n\nevent: wo';
    expect(splitEvents(sent)).toEqual({
      events: [
        { name: "text", data: { delta: "The " } },
        { name: "text", data: { delta: "quote" } },
      ],
      rest: "event: wo",
    });
  });
});
