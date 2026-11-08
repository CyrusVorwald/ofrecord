import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { afterEach, describe, expect, it } from "vitest";
import { BlockIds } from "./page-extensions";

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

const open = () => {
  editor = new Editor({
    extensions: [Document, Paragraph, Text, BlockIds],
    content: {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "first" }, content: [{ type: "text", text: "One two" }] },
        { type: "paragraph", attrs: { id: "second" }, content: [{ type: "text", text: "Three" }] },
      ],
    },
  });
  return editor;
};

/** Every block's id, in order. */
const ids = (e: Editor) => {
  const found: (string | null)[] = [];
  e.state.doc.descendants((node) => {
    if (node.isBlock) found.push(node.attrs.id as string | null);
    return true;
  });
  return found;
};

const allUnique = (e: Editor) => {
  const found = ids(e);
  expect(found.every((id) => typeof id === "string" && id !== "")).toBe(true);
  expect(new Set(found).size).toBe(found.length);
};

describe("block ids (E-12, DECISIONS.md: BlockIds kept over the unique-id extension)", () => {
  it("a split, a paste twice and a drop each leave every block a unique id", () => {
    const e = open();
    // A split: the new block starts with no id and is given one.
    e.commands.setTextSelection(4);
    e.commands.splitBlock();
    expect(ids(e)).toHaveLength(3);
    expect(ids(e)[0]).toBe("first");
    allUnique(e);

    // The same block pasted twice keeps its id only the first time.
    e.commands.setTextSelection(e.state.doc.content.size);
    e.commands.insertContent('<p data-block-id="pasted">Pasted</p>');
    e.commands.insertContent('<p data-block-id="pasted">Pasted</p>');
    expect(ids(e).filter((id) => id === "pasted")).toHaveLength(1);
    allUnique(e);

    // A drop: a range replaced by a slice holding a block whose id is already on the page.
    const copy = e.state.schema.nodes.paragraph?.create(
      { id: "second" },
      e.state.schema.text("Dropped"),
    );
    if (!copy) throw new Error("The schema has no paragraph.");
    e.view.dispatch(e.state.tr.replaceWith(0, 0, copy));
    expect(ids(e).filter((id) => id === "second")).toHaveLength(1);
    allUnique(e);
  });
});
