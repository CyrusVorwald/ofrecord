import { SOURCE_UNAVAILABLE } from "@ofrecord/schemas/page-text";
import type { Node } from "@tiptap/pm/model";

/**
 * A text as an editor holds it, for finding names in it and linking one in place: the text of one
 * or more textblocks (a newline between blocks), the spans already linked (references, citations,
 * mentions), and where an offset in that text stands in the document. An atom counts as its label,
 * as a page's block text counts it (packages/schemas/src/page-text.ts, `blockText`).
 */
export interface TextIndex {
  text: string;
  linked: { start: number; end: number }[];
  /** The document position of an offset in `text`, or null where none stands, as inside an atom. */
  posAt(offset: number): number | null;
}

interface Segment {
  offset: number;
  pos: number;
  length: number;
}

/** What an atom reads as, and whether it is a link: a reference, a citation, or a mention. */
const atomText = (node: Node): { text: string; linked: boolean } => {
  if (node.type.name === "hardBreak") return { text: "\n", linked: false };
  const attrs = node.attrs as { label?: string | null; unavailable?: boolean | null };
  if (node.type.name === "mention") return { text: `@${attrs.label ?? ""}`, linked: true };
  if (attrs.unavailable) return { text: SOURCE_UNAVAILABLE, linked: true };
  return { text: attrs.label ?? "", linked: true };
};

/** The textblocks `blocks`, each with the document position where its content starts. */
export function indexText(blocks: readonly { node: Node; start: number }[]): TextIndex {
  const segments: Segment[] = [];
  const linked: { start: number; end: number }[] = [];
  let text = "";
  blocks.forEach(({ node, start }, i) => {
    if (i > 0) text += "\n";
    node.forEach((child, at) => {
      const pos = start + at;
      if (child.isText) {
        segments.push({ offset: text.length, pos, length: child.text?.length ?? 0 });
        text += child.text ?? "";
        return;
      }
      const atom = atomText(child);
      if (atom.linked) linked.push({ start: text.length, end: text.length + atom.text.length });
      text += atom.text;
    });
  });
  const posAt = (offset: number): number | null => {
    const seg = segments.find((s) => offset >= s.offset && offset <= s.offset + s.length);
    return seg ? seg.pos + (offset - seg.offset) : null;
  };
  return { text, linked, posAt };
}

/** Every textblock of a document, in order, each with where its content starts. */
export function textblocks(doc: Node): { node: Node; start: number }[] {
  const out: { node: Node; start: number }[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    out.push({ node, start: pos + 1 });
    return false;
  });
  return out;
}
