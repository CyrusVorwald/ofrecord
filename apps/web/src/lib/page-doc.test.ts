import type { BlockNode, PageDoc } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { bothChanged, toPageDoc, withHeadBlocks } from "./page-doc";

describe("toPageDoc", () => {
  it("keeps what a page holds and drops the attributes TipTap adds", () => {
    expect(
      toPageDoc({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { id: "h", level: 2, textAlign: "left" },
            content: [{ type: "text", text: "Budget" }],
          },
          {
            type: "paragraph",
            attrs: { id: "p" },
            content: [
              {
                type: "text",
                text: "Link",
                marks: [
                  {
                    type: "link",
                    attrs: { href: "https://example.com", target: "_blank", rel: null },
                  },
                  { type: "highlight" },
                ],
              },
              { type: "hardBreak" },
              {
                type: "reference",
                attrs: {
                  id: "r",
                  target_kind: "decision",
                  target_id: "d",
                  target_version: null,
                  target_block_id: null,
                  target_start: null,
                  target_end: null,
                  quote: null,
                  label: "Approve",
                  unavailable: null,
                },
              },
            ],
          },
          {
            type: "orderedList",
            attrs: { id: "o", start: 3, type: null },
            content: [
              {
                type: "listItem",
                attrs: { id: "i" },
                content: [{ type: "paragraph", attrs: { id: "q" } }],
              },
            ],
          },
          {
            type: "table",
            attrs: { id: "t" },
            content: [
              {
                type: "tableRow",
                attrs: { id: "r1" },
                content: [
                  {
                    type: "tableHeader",
                    attrs: { id: "c", colspan: 1, rowspan: 1, colwidth: null },
                    content: [{ type: "paragraph", attrs: { id: "x" } }],
                  },
                ],
              },
            ],
          },
          { type: "image", attrs: { src: "x" } },
        ],
      }),
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h", level: 2 },
          content: [{ type: "text", text: "Budget" }],
        },
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [
            {
              type: "text",
              text: "Link",
              marks: [{ type: "link", attrs: { href: "https://example.com" } }],
            },
            { type: "hardBreak" },
            {
              type: "reference",
              attrs: {
                id: "r",
                target_kind: "decision",
                target_id: "d",
                target_version: null,
                target_block_id: null,
                target_start: null,
                target_end: null,
                quote: null,
                label: "Approve",
              },
            },
          ],
        },
        {
          type: "orderedList",
          attrs: { id: "o", start: 3 },
          content: [
            {
              type: "listItem",
              attrs: { id: "i" },
              content: [{ type: "paragraph", attrs: { id: "q" } }],
            },
          ],
        },
        {
          type: "table",
          attrs: { id: "t" },
          content: [
            {
              type: "tableRow",
              attrs: { id: "r1" },
              content: [
                {
                  type: "tableHeader",
                  attrs: { id: "c" },
                  content: [{ type: "paragraph", attrs: { id: "x" } }],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("gives an empty list item and an empty cell a paragraph, as a page's schema needs", () => {
    const doc = toPageDoc({
      type: "doc",
      content: [{ type: "bulletList", content: [{ type: "listItem", content: [] }] }],
    });
    expect(doc.content[0]).toEqual({
      type: "bulletList",
      attrs: {},
      content: [{ type: "listItem", attrs: {}, content: [{ type: "paragraph", attrs: {} }] }],
    });
  });
});

const para = (id: string, text: string): BlockNode => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});
const doc = (...content: BlockNode[]): PageDoc => ({ type: "doc", content });

describe("bothChanged", () => {
  it("lists the top-level blocks both sides changed", () => {
    const base = doc(para("a", "One"), para("b", "Two"), para("c", "Three"), para("d", "Four"));
    // The head changed a and b and removed d; mine changed b and c, removed a, and changed d.
    const head = doc(para("a", "One, theirs"), para("b", "Two, theirs"), para("c", "Three"));
    const mine = doc(para("b", "Two, mine"), para("c", "Three, mine"), para("d", "Four, mine"));
    expect(bothChanged(base, head, mine)).toEqual([
      { id: "a", head: para("a", "One, theirs"), mine: undefined },
      { id: "b", head: para("b", "Two, theirs"), mine: para("b", "Two, mine") },
      { id: "d", head: undefined, mine: para("d", "Four, mine") },
    ]);
  });

  it("does not list a block both changed alike, or both removed", () => {
    const base = doc(para("a", "One"), para("b", "Two"));
    const head = doc(para("a", "One, alike"));
    const mine = doc(para("a", "One, alike"));
    expect(bothChanged(base, head, mine)).toEqual([]);
  });
});

describe("withHeadBlocks", () => {
  it("takes the head's version of each conflicting block, removed or brought back", () => {
    const head = doc(para("a", "One, theirs"), para("b", "Two, theirs"), para("c", "Three"));
    const mine = doc(para("b", "Two, mine"), para("c", "Three, mine"), para("d", "Four, mine"));
    expect(withHeadBlocks(mine, head, ["a", "b", "d"])).toEqual(
      doc(para("a", "One, theirs"), para("b", "Two, theirs"), para("c", "Three, mine")),
    );
  });
});
