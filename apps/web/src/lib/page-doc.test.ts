import { describe, expect, it } from "vitest";
import { sameDoc, toPageDoc } from "./page-doc";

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

describe("sameDoc", () => {
  it("compares by what a page holds, whatever the key order", () => {
    const a = toPageDoc({
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p" }, content: [{ type: "text", text: "A" }] }],
    });
    const b = JSON.parse(
      '{"content":[{"content":[{"text":"A","type":"text"}],"attrs":{"id":"p"},"type":"paragraph"}],"type":"doc"}',
    );
    expect(sameDoc(a, b)).toBe(true);
    expect(sameDoc(a, toPageDoc({ type: "doc", content: [] }))).toBe(false);
  });
});
