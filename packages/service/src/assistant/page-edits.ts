import { blockTexts, type PageDoc } from "@ofrecord/schemas";

/**
 * Selection actions on a page (ADR 0016, section 3; docs/client-architecture.md, Pages): the
 * assistant changes a page only by an operation on one named block, replacing its text or
 * inserting a paragraph after it, as Slack's canvases take section edits. Pure: the page's document
 * is slice A's `PageDoc` (`@ofrecord/schemas`), blocks with ids, its text counted by A's
 * `blockTexts`, and a new document comes out,
 * which the turn proposes as a `save-page-revision` the gateway holds as the person's Draft.
 */

/** A page's node as the walk below reads it, whatever its kind. */
type Node = { type: string; attrs?: { id?: string | null }; content?: Node[]; text?: string };
const nodesOf = (doc: PageDoc) => doc.content as Node[];

const selectionActions = ["shorten", "draft_section", "find_citations"] as const;
export type SelectionAction = (typeof selectionActions)[number];

/** What each action asks of the model, beside the passage. */
export const actionAsks: Record<SelectionAction, string> = {
  shorten:
    "Shorten the passage below to about half its length, keeping every fact. Answer with the shorter text alone.",
  draft_section:
    "Draft the section the heading below introduces, in two to five sentences, each resting on the case's results. Answer with the section's text alone.",
  find_citations:
    "Find the results of this case that support or contradict the passage below, citing each, and say which claims none of them supports.",
};

/** The block with `id`, wherever it sits, or null. */
export function findBlock(doc: PageDoc, id: string): Node | null {
  const walk = (nodes: Node[]): Node | null => {
    for (const n of nodes) {
      if (n.attrs?.id === id) return n;
      const inner = walk(n.content ?? []);
      if (inner) return inner;
    }
    return null;
  };
  return walk(nodesOf(doc));
}

/** A paragraph's or a heading's text as the page counts it (`blockTexts`), or null. */
export const blockText = (doc: PageDoc, id: string): string | null =>
  blockTexts(doc).get(id) ?? null;

const paragraph = (id: string, text: string): Node => ({
  type: "paragraph",
  attrs: { id },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});

/** Replaces `nodes`' block `id` by `make(block)`'s nodes, at whatever depth it sits. */
function replaceIn(nodes: Node[], id: string, make: (block: Node) => Node[]): [Node[], boolean] {
  let found = false;
  const out = nodes.flatMap((n) => {
    if (found) return [n];
    if (n.attrs?.id === id) {
      found = true;
      return make(n);
    }
    if (!n.content) return [n];
    const [content, inner] = replaceIn(n.content, id, make);
    found = inner;
    return [inner ? { ...n, content } : n];
  });
  return [out, found];
}

/**
 * The document after one section operation: `replace` sets the block's text, keeping its kind and
 * id; `insert_after` adds a paragraph with `newId` after it. Null when the block is not there.
 */
export function sectionEdit(
  doc: PageDoc,
  edit: { op: "replace" | "insert_after"; blockId: string; text: string; newId: string },
): PageDoc | null {
  const target = findBlock(doc, edit.blockId);
  // Only a paragraph's or a heading's text is replaced whole; a list or a table is edited inside.
  if (!target || (edit.op === "replace" && !["paragraph", "heading"].includes(target.type)))
    return null;
  const [content, found] = replaceIn(nodesOf(doc), edit.blockId, (block) =>
    edit.op === "replace"
      ? [{ ...block, content: edit.text ? [{ type: "text", text: edit.text }] : [] }]
      : [block, paragraph(edit.newId, edit.text)],
  );
  return found ? { type: "doc", content: content as PageDoc["content"] } : null;
}
