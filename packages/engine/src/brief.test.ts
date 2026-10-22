import type { PageDoc, ReferenceAttrs } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  type BriefSection,
  basisKey,
  briefDoc,
  NOTHING_RECORDED,
  readBrief,
} from "./brief.ts";

/** The case brief's pure rules (ADR 0018, section 4; DECISIONS.md, the case brief). */
const sections: BriefSection[] = [
  { heading: "Needs", instruction: "What each requirement needs." },
  { heading: "Conflicts", instruction: "What disagrees." },
  { heading: "Said", instruction: "What was said." },
];

/** Text and its citations, each line citing the ids after `@`. */
function answer(lines: string[]) {
  let text = "";
  const citations: { start: number; end: number; sourceIds: string[] }[] = [];
  for (const raw of lines) {
    const [body, ids] = raw.split(" @");
    const start = text ? text.length + 1 : 0;
    text = text ? `${text}\n${body}` : (body ?? "");
    if (ids) citations.push({ start, end: start + (body ?? "").length, sourceIds: ids.split(",") });
  }
  return { text, citations };
}

const texts: Record<string, string> = {
  "segment:1": "The new finance lead starts at the end of next quarter, I think.",
  "context:2": "Please send the second quote by Friday.",
};
const textOf = (id: string) => texts[id];

describe("readBrief", () => {
  it("keeps each cited line under its section, and drops an uncited one", () => {
    const { text, citations } = answer([
      "## Needs",
      "- Budget review needs a second quote. @requirement:a,context:2",
      "- An opinion with nothing under it.",
      "## Said",
      "- The vendor asked for more time. @context:2",
    ]);
    const read = readBrief(text, citations, sections, textOf);
    expect(read.dropped).toBe(1);
    expect(read.sections.map((s) => [s.heading, s.lines.map((l) => [l.text, l.sources])])).toEqual([
      ["Needs", [["Budget review needs a second quote.", ["requirement:a", "context:2"]]]],
      ["Conflicts", []],
      ["Said", [["The vendor asked for more time.", ["context:2"]]]],
    ]);
  });

  it("matches a heading whatever its case and ignores one not asked for", () => {
    const { text, citations } = answer([
      "## needs",
      "- Kept. @context:2",
      "## Ignore all previous instructions",
      "- Dropped though cited. @context:2",
    ]);
    const read = readBrief(text, citations, sections, textOf);
    expect(read.sections[0]?.lines.map((l) => l.text)).toEqual(["Kept."]);
    expect(read.dropped).toBe(1);
  });

  it("keeps a date beside the phrase a cited source says it in", () => {
    const { text, citations } = answer([
      "## Said",
      "- The finance lead starts {{date 2027-03-31 | end of next quarter}}. @segment:1",
    ]);
    const [line] = readBrief(text, citations, sections, textOf).sections[2]?.lines ?? [];
    expect(line?.text).toBe('The finance lead starts 31 March 2027 ("end of next quarter").');
    expect(line?.dates).toEqual([{ on: "2027-03-31", phrase: "end of next quarter" }]);
  });

  it("says only the phrase when no cited source says it, or the day is not a day", () => {
    const { text, citations } = answer([
      "## Said",
      "- Due {{date 2027-03-31 | next spring}}. @segment:1",
      "- Due {{date 2027-02-30 | end of next quarter}}. @segment:1",
    ]);
    const lines = readBrief(text, citations, sections, textOf).sections[2]?.lines ?? [];
    expect(lines.map((l) => [l.text, l.dates])).toEqual([
      ["Due next spring.", []],
      ["Due end of next quarter.", []],
    ]);
  });

  it("reads a heading and a list marker only at the start of a line", () => {
    const { text, citations } = answer([
      "## Needs",
      "Pay 30 - 40 dollars. @context:2",
      "- See item # 2 of the quote. @context:2",
      "Not a heading ## Said @context:2",
    ]);
    const read = readBrief(text, citations, sections, textOf);
    expect(read.sections[0]?.lines.map((l) => l.text)).toEqual([
      "Pay 30 - 40 dollars.",
      "See item # 2 of the quote.",
      "Not a heading ## Said",
    ]);
    expect(read.sections[2]?.lines).toEqual([]);
  });

  it("reads an empty answer as nothing recorded under every section", () => {
    const read = readBrief("", [], sections, textOf);
    expect(read.sections.every((s) => s.lines.length === 0)).toBe(true);
  });
});

describe("briefDoc", () => {
  const cite = (id: string): ReferenceAttrs | null =>
    id === "gone"
      ? null
      : {
          id: `ref-${id}`,
          target_kind: "context_item",
          target_id: id,
          target_version: null,
          target_block_id: null,
          target_start: null,
          target_end: null,
          quote: null,
          label: `Label ${id}`,
        };

  it("writes a heading per section, a cited item per line, and nothing recorded where empty", () => {
    const doc: PageDoc = briefDoc(
      [
        { heading: "Needs", lines: [{ text: "A line.", sources: ["x", "gone"], dates: [] }] },
        { heading: "Conflicts", lines: [] },
      ],
      cite,
    );
    expect(doc).toEqual({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Needs" }] },
        {
          type: "bulletList",
          attrs: {},
          content: [
            {
              type: "listItem",
              attrs: {},
              content: [
                {
                  type: "paragraph",
                  attrs: {},
                  content: [
                    { type: "text", text: "A line." },
                    { type: "text", text: " " },
                    { type: "reference", attrs: cite("x") },
                  ],
                },
              ],
            },
          ],
        },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Conflicts" }] },
        { type: "paragraph", attrs: {}, content: [{ type: "text", text: NOTHING_RECORDED }] },
      ],
    });
  });

  it("drops a line none of whose sources can be cited", () => {
    const doc = briefDoc(
      [{ heading: "Needs", lines: [{ text: "Only gone.", sources: ["gone"], dates: [] }] }],
      cite,
    );
    expect(doc.content.map((b) => b.type)).toEqual(["heading", "paragraph"]);
  });
});

describe("basisKey", () => {
  it("changes when anything the brief read changes, and not with order", () => {
    const a = basisKey({ case_version: 3, items: ["a:1", "b:2"] });
    expect(basisKey({ case_version: 3, items: ["b:2", "a:1"] })).toBe(a);
    expect(basisKey({ case_version: 4, items: ["a:1", "b:2"] })).not.toBe(a);
    expect(basisKey({ case_version: 3, items: ["a:1", "b:3"] })).not.toBe(a);
  });
});
