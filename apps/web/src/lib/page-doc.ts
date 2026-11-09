import type {
  BlockNode,
  CellNode,
  InlineNode,
  ListItemNode,
  ListNode,
  Mark,
  PageDoc,
  ParagraphNode,
  ReferenceAttrs,
  TableRowNode,
} from "@ofrecord/schemas";
import { sameValue } from "./same-value";

/**
 * The editor's document as the page's strict content (packages/schemas/src/page.ts): TipTap writes
 * attributes the server does not keep (a list's type, a cell's width, a link's target), and leaves
 * out a block's id until the block-id plugin has run, so each node is read for what a page holds and
 * nothing else. Pure, so the editor and its tests share it.
 */

interface Json {
  type?: string | undefined;
  attrs?: Record<string, unknown> | undefined;
  content?: Json[] | undefined;
  text?: string | undefined;
  marks?: { type: string; attrs?: Record<string, unknown> | undefined }[] | undefined;
}

const idOf = (node: Json) =>
  typeof node.attrs?.id === "string" && node.attrs.id !== "" ? { id: node.attrs.id } : {};

const SIMPLE_MARKS = new Set(["bold", "italic", "strike", "code"]);

function marksOf(node: Json): Mark[] {
  return (node.marks ?? []).flatMap((m): Mark[] => {
    if (SIMPLE_MARKS.has(m.type)) return [{ type: m.type as "bold" }];
    const href = m.attrs?.href;
    return m.type === "link" && typeof href === "string" ? [{ type: "link", attrs: { href } }] : [];
  });
}

function inlineOf(node: Json): InlineNode[] {
  if (node.type === "hardBreak") return [{ type: "hardBreak" }];
  if (node.type === "reference")
    return [{ type: "reference", attrs: referenceAttrs(node.attrs ?? {}) }];
  if (node.type !== "text" || !node.text) return [];
  const marks = marksOf(node);
  return [{ type: "text", text: node.text, ...(marks.length ? { marks } : {}) }];
}

const text = (v: unknown) => (typeof v === "string" ? v : null);
const count = (v: unknown) => (typeof v === "number" ? v : null);

/** A reference's own attributes, `unavailable` only when set. */
function referenceAttrs(a: Record<string, unknown>): ReferenceAttrs {
  return {
    id: String(a.id),
    target_kind: a.target_kind as ReferenceAttrs["target_kind"],
    target_id: String(a.target_id),
    target_version: count(a.target_version),
    target_block_id: text(a.target_block_id),
    target_start: count(a.target_start),
    target_end: count(a.target_end),
    quote: text(a.quote),
    label: String(a.label),
    ...(a.unavailable === true ? { unavailable: true } : {}),
  };
}

const inlines = (node: Json) => {
  const content = (node.content ?? []).flatMap(inlineOf);
  return content.length ? { content } : {};
};

const paragraph = (node: Json): ParagraphNode => ({
  type: "paragraph",
  attrs: idOf(node),
  ...inlines(node),
});

function listItem(node: Json): ListItemNode {
  const content = (node.content ?? []).flatMap((child): (ParagraphNode | ListNode)[] => {
    if (child.type === "paragraph") return [paragraph(child)];
    const list = listOf(child);
    return list ? [list] : [];
  });
  return {
    type: "listItem",
    attrs: idOf(node),
    content: content.length ? content : [{ type: "paragraph", attrs: {} }],
  };
}

function listOf(node: Json): ListNode | undefined {
  const items = (node.content ?? []).filter((c) => c.type === "listItem").map(listItem);
  if (items.length === 0) return undefined;
  if (node.type === "bulletList") return { type: "bulletList", attrs: idOf(node), content: items };
  if (node.type !== "orderedList") return undefined;
  const start = Number(node.attrs?.start ?? 1);
  return {
    type: "orderedList",
    attrs: { ...idOf(node), ...(Number.isInteger(start) && start !== 1 ? { start } : {}) },
    content: items,
  };
}

function cell(node: Json): CellNode {
  const span = (key: "colspan" | "rowspan") => {
    const n = Number(node.attrs?.[key] ?? 1);
    return Number.isInteger(n) && n > 1 ? { [key]: n } : {};
  };
  const paragraphs = (node.content ?? []).filter((c) => c.type === "paragraph").map(paragraph);
  return {
    type: node.type === "tableHeader" ? "tableHeader" : "tableCell",
    attrs: { ...idOf(node), ...span("colspan"), ...span("rowspan") },
    content: paragraphs.length ? paragraphs : [{ type: "paragraph", attrs: {} }],
  };
}

function blockOf(node: Json): BlockNode | undefined {
  if (node.type === "paragraph") return paragraph(node);
  if (node.type === "heading") {
    const level = Number(node.attrs?.level ?? 1);
    return {
      type: "heading",
      attrs: { ...idOf(node), level: (level >= 1 && level <= 3 ? level : 3) as 1 | 2 | 3 },
      ...inlines(node),
    };
  }
  if (node.type === "table") {
    const rows = (node.content ?? [])
      .filter((r) => r.type === "tableRow")
      .map(
        (r): TableRowNode => ({
          type: "tableRow",
          attrs: idOf(r),
          content: (r.content ?? []).map(cell),
        }),
      )
      .filter((r) => r.content.length > 0);
    return rows.length ? { type: "table", attrs: idOf(node), content: rows } : undefined;
  }
  return listOf(node);
}

/** The editor's JSON as a page's content: every block it knows, with only what a page keeps. */
export function toPageDoc(json: object): PageDoc {
  const content = (json as Json).content ?? [];
  return { type: "doc", content: content.flatMap((n) => blockOf(n) ?? []) };
}

/** A block both sides changed: the head's version and the reader's, either absent where removed. */
export interface BothChanged {
  id: string;
  head: BlockNode | undefined;
  mine: BlockNode | undefined;
}

const blocksById = (doc: PageDoc) => new Map(doc.content.map((b) => [b.attrs.id ?? "", b]));

/**
 * The top-level blocks both the head and the reader's change made from `base` changed or removed,
 * each differently, by id in the base's order: what the server's block merge refuses as
 * `page-merge-conflict` (the engine's `mergeBlocks`, which the web cannot import).
 */
export function bothChanged(base: PageDoc, head: PageDoc, mine: PageDoc): BothChanged[] {
  const [b, h, m] = [blocksById(base), blocksById(head), blocksById(mine)];
  const changed = (side: Map<string, BlockNode>, id: string) => !sameValue(b.get(id), side.get(id));
  return [...b.keys()]
    .filter((id) => changed(h, id) && changed(m, id) && !sameValue(h.get(id), m.get(id)))
    .map((id) => ({ id, head: h.get(id), mine: m.get(id) }));
}

/**
 * The reader's change with each block in `conflicts` as `head` has it now, so the server's merge
 * takes the rest: a block the head removed leaves, and one the reader removed comes back after the
 * nearest block before it in the head.
 */
export function withHeadBlocks(mine: PageDoc, head: PageDoc, conflicts: string[]): PageDoc {
  const h = blocksById(head);
  let content = mine.content.flatMap((block) => {
    const id = block.attrs.id ?? "";
    if (!conflicts.includes(id)) return [block];
    const theirs = h.get(id);
    return theirs ? [theirs] : [];
  });
  head.content.forEach((block, i) => {
    const id = block.attrs.id ?? "";
    if (!conflicts.includes(id) || content.some((c) => c.attrs.id === id)) return;
    const before = head.content
      .slice(0, i)
      .map((x) => x.attrs.id)
      .reverse()
      .find((prior) => content.some((c) => c.attrs.id === prior));
    const at = before === undefined ? 0 : content.findIndex((c) => c.attrs.id === before) + 1;
    content = [...content.slice(0, at), block, ...content.slice(at)];
  });
  return { type: "doc", content };
}
