import { getSchema } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { describe, expect, it } from "vitest";
import { Reference } from "./page-extensions";
import { indexText, textblocks } from "./text-index";

const schema = getSchema([Document, Paragraph, Text, HardBreak, Reference]);

describe("a text index of the editor's document", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Acme asked" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "reference", attrs: { id: "r", label: "Procurement policy, version 1" } },
          { type: "text", text: " and Acme." },
        ],
      },
    ],
  });
  const index = indexText(textblocks(doc));

  it("reads every block, a reference by its label, with a newline between blocks", () => {
    expect(index.text).toBe("Acme asked\nSee Procurement policy, version 1 and Acme.");
    expect(index.linked).toEqual([{ start: 15, end: 44 }]);
  });

  it("maps an offset back to where its words stand, and none inside a reference", () => {
    const at = index.text.lastIndexOf("Acme");
    const from = index.posAt(at);
    const to = index.posAt(at + 4);
    expect(from === null || to === null ? null : doc.textBetween(from, to)).toBe("Acme");
    expect(doc.textBetween(index.posAt(0) ?? 0, index.posAt(4) ?? 0)).toBe("Acme");
    expect(index.posAt(20)).toBeNull();
  });
});
