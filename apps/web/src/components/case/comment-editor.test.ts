import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { describe, expect, it } from "vitest";
import { fromMarkdown, matching, toMarkdown } from "./comment-editor";

const ADA = "0190a000-0000-7000-8000-0000000000a1";

/** Markdown read into the editor and written back, twice, so a round trip is stable. */
const roundTrip = (markdown: string) => {
  const once = toMarkdown(fromMarkdown(markdown));
  expect(toMarkdown(fromMarkdown(once))).toBe(once);
  return once;
};

describe("the editor's markdown", () => {
  it("keeps every node and mark it holds through a round trip", () => {
    for (const markdown of [
      "Plain words.",
      "**bold** *italic* ~~struck~~ `code` [a link](https://example.com/q)",
      "First line\\\nsecond line",
      "One paragraph.\n\nAnother.",
      "- one\n- two\n  - nested",
      "3. three\n4. four",
      "> quoted\\\n> lines",
      "```\nconst a = 1;\n```",
      `Thanks ${mentionMarkdown("Ada Approver", ADA)}.`,
      "Escaped \\*stars\\* and \\[brackets\\]",
      "A bare address, https://example.com/a_b, stays bare.",
    ]) {
      expect(roundTrip(markdown), markdown).toBe(markdown);
    }
  });

  it("keeps a mention's label with brackets and parentheses as typed", () => {
    const markdown = mentionMarkdown("Ada [QA] (Lead)", ADA);
    const doc = fromMarkdown(markdown);
    expect(doc.firstChild?.firstChild?.type.name).toBe("mention");
    expect(doc.firstChild?.firstChild?.attrs).toMatchObject({ id: ADA, label: "Ada [QA] (Lead)" });
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("reads what markdown the editor cannot hold as text, and a line break as a break", () => {
    expect(roundTrip("# Not a heading")).toBe("\\# Not a heading");
    expect(roundTrip("one\ntwo")).toBe("one\\\ntwo");
    expect(roundTrip("<b>raw</b>")).toBe("<b>raw</b>");
    expect(roundTrip("[x](javascript:alert(1))")).toBe("\\[x\\](javascript:alert(1))");
  });

  it("escapes markdown typed as text, so it posts as typed", () => {
    const doc = fromMarkdown("");
    const typed = doc.type.schema.node("doc", null, [
      doc.type.schema.node("paragraph", null, [doc.type.schema.text("2 * 3 = 6, not **bold**")]),
    ]);
    expect(toMarkdown(typed)).toBe("2 \\* 3 = 6, not \\*\\*bold\\*\\*");
  });
});

describe("whom the mention menu offers", () => {
  it("matches the start of any word of a name, ignoring case, at most eight", () => {
    const person = (display_name: string, i = 0) => ({ actor_id: `id-${i}`, display_name });
    const names = (query: string, people = [person("Rowan Reviewer"), person("Ada Approver")]) =>
      matching(people, query).map((p) => p.display_name);
    expect(names("rev")).toEqual(["Rowan Reviewer"]);
    expect(names("A")).toEqual(["Ada Approver"]);
    expect(names("view")).toEqual([]);
    expect(names("")).toEqual(["Rowan Reviewer", "Ada Approver"]);
    expect(
      matching(
        Array.from({ length: 9 }, (_, i) => person("Sam", i)),
        "s",
      ),
    ).toHaveLength(8);
  });
});
