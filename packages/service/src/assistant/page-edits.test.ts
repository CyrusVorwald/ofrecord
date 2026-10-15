import type { PageDoc } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { blockText, sectionEdit } from "./page-edits.ts";

/** Section operations on a page's document (ADR 0016, section 3): one named block at a time. */
const doc: PageDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { id: "h1", level: 2 }, content: [{ type: "text", text: "Budget" }] },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "The reviewer asked about the second quote, " },
        { type: "text", text: "twice." },
      ],
    },
    {
      type: "bulletList",
      attrs: { id: "l1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "i1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p2" },
              content: [{ type: "text", text: "Risk: new lead." }],
            },
          ],
        },
      ],
    },
  ],
};

describe("section operations on a page", () => {
  it("reads a block's text wherever it sits", () => {
    expect(blockText(doc, "p1")).toBe("The reviewer asked about the second quote, twice.");
    expect(blockText(doc, "p2")).toBe("Risk: new lead.");
    expect(blockText(doc, "nope")).toBeNull();
  });

  it("replaces one block's text, keeping its kind, its id, and every other block as it was", () => {
    const edited = sectionEdit(doc, {
      op: "replace",
      blockId: "p2",
      text: "Risk: lead.",
      newId: "x",
    });
    expect(blockText(edited as PageDoc, "p2")).toBe("Risk: lead.");
    expect(edited?.content[0]).toBe(doc.content[0]);
    expect(edited?.content[1]).toBe(doc.content[1]);
  });

  it("inserts a paragraph after a heading, and leaves a list or table whole rather than flattening it", () => {
    const drafted = sectionEdit(doc, {
      op: "insert_after",
      blockId: "h1",
      text: "Two quotes.",
      newId: "n1",
    });
    expect(drafted?.content.map((b) => b.attrs?.id)).toEqual(["h1", "n1", "p1", "l1"]);
    expect(sectionEdit(doc, { op: "replace", blockId: "l1", text: "x", newId: "y" })).toBeNull();
    expect(sectionEdit(doc, { op: "replace", blockId: "gone", text: "x", newId: "y" })).toBeNull();
  });
});
