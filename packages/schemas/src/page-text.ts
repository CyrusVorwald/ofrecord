/**
 * A page's content (ADR 0016, section 4; docs/client/pages.md, Pages and references) as plain
 * data with no zod, so the browser and the server read it with the same functions: its blocks and
 * their ids, each block's text, the references it holds, the Markdown its hash is taken over, the
 * cite links Comments and reasons carry, and the change between two revisions. Offsets count UTF-16
 * code units, as JavaScript and ProseMirror do.
 */

import { UUID } from "./uuid.ts";

/**
 * The addresses a link in a page or a Comment may go to: http, https, and mailto, never a script
 * (OWASP's allow-list of URL schemes), in any case, as a scheme is (RFC 3986, 3.1). One rule, which
 * page.ts's schema, the comment reader, and the editors read, and OpenAPI publishes as it is: the
 * case is in the class, not a flag, since a pattern there carries none.
 */
export const ALLOWED_LINK = /^(?:[hH][tT][tT][pP][sS]?|[mM][aA][iI][lL][tT][oO]):/;
export const isAllowedLink = (url: string): boolean => ALLOWED_LINK.test(url);

export const pageKinds = ["minutes", "determination", "memo", "analysis"] as const;
export type PageKind = (typeof pageKinds)[number];

/** Each kind of page by name: the Document type a first Freeze creates, and the menu that starts one. */
export const pageKindNames: Record<PageKind, string> = {
  minutes: "Minutes",
  determination: "Determination",
  memo: "Memo",
  analysis: "Analysis",
};

/**
 * What a Reference may point to (ADR 0016, section 2), and where one may be written. An Evidence
 * item, a Comment, and a history entry are cited by the assistant's answers (wave 6), which resolve
 * through the same reader as a page's references.
 */
export const referenceTargetKinds = [
  "policy_version",
  "document_version",
  "decision",
  "case_requirement",
  "transcript_segment",
  "page_block",
  "record",
  "case",
  "evidence",
  "comment",
  "case_history",
  "context_item",
] as const;
export type ReferenceTargetKind = (typeof referenceTargetKinds)[number];
export const referenceSourceKinds = [
  "page_revision",
  "comment_version",
  "case_history",
  "draft",
] as const;
export type ReferenceSourceKind = (typeof referenceSourceKinds)[number];

/** Who wrote a span of a page: a person, the assistant, or an Agent. */
export const spanAuthors = ["person", "assistant", "agent"] as const;
export type SpanAuthor = (typeof spanAuthors)[number];

/** The words a page shows in place of a reference whose target the reader cannot read. */
export const SOURCE_UNAVAILABLE = "Source unavailable";

export interface ReferenceAttrs {
  /** The reference's own id, kept across revisions while the reference stays. */
  id: string;
  target_kind: ReferenceTargetKind;
  target_id: string;
  target_version: number | null;
  /** The cited block of a frozen page (`page_block`). */
  target_block_id: string | null;
  target_start: number | null;
  target_end: number | null;
  /** The cited span's text, chosen from the target, never typed. */
  quote: string | null;
  /** The target's name and version as it read when cited. */
  label: string;
  /** Set on a reader's copy whose target they cannot read: the label and quote are withheld. */
  unavailable?: boolean;
  /** Where it opens, as the server last resolved it for its reader (`landingHref`). */
  href?: string;
}

export type Mark =
  | { type: "bold" | "italic" | "strike" | "code" }
  | { type: "link"; attrs: { href: string } };
interface TextNode {
  type: "text";
  text: string;
  marks?: Mark[];
}
interface HardBreakNode {
  type: "hardBreak";
}
interface ReferenceNode {
  type: "reference";
  attrs: ReferenceAttrs;
}
export type InlineNode = TextNode | HardBreakNode | ReferenceNode;

export interface ParagraphNode {
  type: "paragraph";
  attrs: { id?: string };
  content?: InlineNode[];
}
interface HeadingNode {
  type: "heading";
  attrs: { id?: string; level: 1 | 2 | 3 };
  content?: InlineNode[];
}
export interface ListItemNode {
  type: "listItem";
  attrs: { id?: string };
  content: (ParagraphNode | ListNode)[];
}
interface BulletListNode {
  type: "bulletList";
  attrs: { id?: string };
  content: ListItemNode[];
}
interface OrderedListNode {
  type: "orderedList";
  attrs: { id?: string; start?: number };
  content: ListItemNode[];
}
export type ListNode = BulletListNode | OrderedListNode;
export interface CellNode {
  type: "tableCell" | "tableHeader";
  attrs: { id?: string; colspan?: number; rowspan?: number };
  content: ParagraphNode[];
}
export interface TableRowNode {
  type: "tableRow";
  attrs: { id?: string };
  content: CellNode[];
}
interface TableNode {
  type: "table";
  attrs: { id?: string };
  content: TableRowNode[];
}
export type BlockNode = ParagraphNode | HeadingNode | ListNode | TableNode;
type TextblockNode = ParagraphNode | HeadingNode;
type AnyBlock = BlockNode | ListItemNode | TableRowNode | CellNode;
export interface PageDoc {
  type: "doc";
  content: BlockNode[];
}

const childrenOf = (node: AnyBlock): AnyBlock[] =>
  node.type === "paragraph" || node.type === "heading" ? [] : (node.content as AnyBlock[]);

/** Every block of the page in document order, containers before what they hold. */
function blocksOf(doc: PageDoc): AnyBlock[] {
  const out: AnyBlock[] = [];
  const walk = (node: AnyBlock) => {
    out.push(node);
    for (const child of childrenOf(node)) walk(child);
  };
  for (const block of doc.content) walk(block);
  return out;
}

/** The paragraphs and headings, the blocks that hold text, in document order. */
const textblocksOf = (doc: PageDoc): TextblockNode[] =>
  blocksOf(doc).filter((b): b is TextblockNode => b.type === "paragraph" || b.type === "heading");

/** One inline node's text: a reference reads as its label, or that its source is unavailable. */
const inlineText = (node: InlineNode): string => {
  if (node.type === "text") return node.text;
  if (node.type === "hardBreak") return "\n";
  return node.attrs.unavailable ? SOURCE_UNAVAILABLE : node.attrs.label;
};

/** A block's text, the string its author spans and citing spans count in. */
const blockText = (block: TextblockNode): string => (block.content ?? []).map(inlineText).join("");

/** Each block's id and text, in document order. */
export const blockTexts = (doc: PageDoc): Map<string, string> =>
  new Map(textblocksOf(doc).map((b) => [b.attrs.id ?? "", blockText(b)]));

/** A reference of the page and where it stands: its block and the span of its label there. */
export interface PlacedReference {
  attrs: ReferenceAttrs;
  block_id: string;
  start: number;
  end: number;
}

export function referencesOf(doc: PageDoc): PlacedReference[] {
  const out: PlacedReference[] = [];
  for (const block of textblocksOf(doc)) {
    let at = 0;
    for (const node of block.content ?? []) {
      const length = inlineText(node).length;
      if (node.type === "reference")
        out.push({
          attrs: node.attrs,
          block_id: block.attrs.id ?? "",
          start: at,
          end: at + length,
        });
      at += length;
    }
  }
  return out;
}

/**
 * Gives every block an id, keeping those it has: `mint` makes a new one. Answers the ids that
 * appear more than once, which a page refuses, since a citation to a block must name one block.
 */
export function withBlockIds(
  doc: PageDoc,
  mint: () => string,
): { doc: PageDoc; repeated: string[] } {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const fill = <N extends AnyBlock>(node: N): N => {
    const id = node.attrs.id ?? mint();
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
    const attrs = { ...node.attrs, id };
    if (node.type === "paragraph" || node.type === "heading") return { ...node, attrs };
    return { ...node, attrs, content: (node.content as AnyBlock[]).map(fill) } as N;
  };
  return { doc: { type: "doc", content: doc.content.map(fill) }, repeated: [...repeated] };
}

// Cite links -------------------------------------------------------------------------------------

export interface CiteTarget {
  target_kind: ReferenceTargetKind;
  target_id: string;
  target_version: number | null;
  target_block_id: string | null;
  target_start: number | null;
  target_end: number | null;
}

/** A block's id, as regular-expression source: 1 to 64 letters, digits, dashes, or underscores. */
export const BLOCK_ID = "[A-Za-z0-9_-]{1,64}";

const CITE_SCHEME = "cite";
const CITE = new RegExp(
  `^${CITE_SCHEME}:(${referenceTargetKinds.join("|")})/(${UUID})(?:/(${BLOCK_ID}))?(?:@(\\d{1,9}))?(?:#(\\d{1,9})-(\\d{1,9}))?$`,
);

/** The link a citation is written as: `cite:<kind>/<id>[/<block>][@<version>][#<start>-<end>]`. */
export function citeLink(t: CiteTarget): string {
  const block = t.target_block_id === null ? "" : `/${t.target_block_id}`;
  const version = t.target_version === null ? "" : `@${t.target_version}`;
  const span =
    t.target_start === null || t.target_end === null ? "" : `#${t.target_start}-${t.target_end}`;
  return `${CITE_SCHEME}:${t.target_kind}/${t.target_id}${block}${version}${span}`;
}

/** The target a cite link names, or null when it names none OfRecord can cite. */
export function parseCiteLink(href: string): CiteTarget | null {
  const m = CITE.exec(href);
  if (!m) return null;
  const kind = m[1] as ReferenceTargetKind;
  const block = m[3] ?? null;
  if ((kind === "page_block") !== (block !== null)) return null;
  const start = m[5] === undefined ? null : Number(m[5]);
  const end = m[6] === undefined ? null : Number(m[6]);
  if (start !== null && end !== null && end <= start) return null;
  return {
    target_kind: kind,
    target_id: (m[2] as string).toLowerCase(),
    target_version: m[4] === undefined ? null : Number(m[4]),
    target_block_id: block,
    target_start: start,
    target_end: end,
  };
}

/** A cite link in a Comment's or a reason's Markdown, the span of the whole link, and its label. */
export interface WrittenCitation extends CiteTarget {
  label: string;
  start: number;
  end: number;
}

const WRITTEN = /\[((?:[^\]\\\n]|\\.){1,500})\]\((cite:[^)\s]{1,200})\)/g;

/** Every cite link written in a text, in order; an escaped bracket starts none. */
export function citationsIn(text: string): WrittenCitation[] {
  const out: WrittenCitation[] = [];
  for (const m of text.matchAll(WRITTEN)) {
    const at = m.index ?? 0;
    // A bracket after an odd run of backslashes is escaped; after an even one, the backslashes are.
    let slashes = 0;
    while (text[at - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 1) continue;
    const target = parseCiteLink(m[2] as string);
    if (!target) continue;
    const label = (m[1] as string).replace(/\\(.)/g, "$1");
    out.push({ ...target, label, start: at, end: at + m[0].length });
  }
  return out;
}

/** A citation as Markdown, its label escaped, as the comment editor and the reason field write it. */
export const writeCitation = (label: string, target: CiteTarget): string =>
  `[${label.replace(/[\\[\]]/g, "\\$&")}](${citeLink(target)})`;

const kindWords: Record<ReferenceTargetKind, string> = {
  policy_version: "Policy version",
  document_version: "Evidence version",
  decision: "Decision",
  case_requirement: "Step",
  transcript_segment: "Transcript segment",
  page_block: "Block of frozen page version",
  record: "Record",
  case: "Case",
  evidence: "Evidence item",
  comment: "Comment",
  case_history: "History entry",
  context_item: "Context item",
};

/**
 * A citation as a printed record states it, stable and readable without a link: what kind of thing
 * it cites, its id, the version pinned, and the span quoted, "Policy version 0192…, version 3,
 * characters 0 to 18".
 */
export function citationText(t: CiteTarget): string {
  const block = t.target_block_id === null ? "" : `, block ${t.target_block_id}`;
  const version = t.target_version === null ? "" : `, version ${t.target_version}`;
  const span =
    t.target_start === null || t.target_end === null
      ? ""
      : `, characters ${t.target_start} to ${t.target_end}`;
  return `${kindWords[t.target_kind]} ${t.target_id}${block}${version}${span}`;
}

/** Text with each cite link shown as its label alone, for a place that renders no links. */
export const withoutCiteLinks = (text: string): string => {
  let out = "";
  let at = 0;
  for (const c of citationsIn(text)) {
    out += `${text.slice(at, c.start)}${c.label}`;
    at = c.end;
  }
  return out + text.slice(at);
};

// Markdown ----------------------------------------------------------------------------------------

/**
 * Text with every character escaped that Markdown would read as markup inline: emphasis, code,
 * links, tables, and `<` and `&`, which would open HTML or a character reference.
 */
const escapeText = (text: string) => text.replace(/[\\`*_[\]~|<&]/g, "\\$&");

/**
 * A paragraph's Markdown with what would open a block at the start of a line escaped, the first
 * line's and each after a hard break: leading spaces and tabs, which would indent it into code or
 * be dropped, as character references; a heading's `#`s; a quote's `>`; a list's bullet or number
 * (CommonMark's `1.` and `1)`); and a rule's or a setext heading's `-`, `+` and `=`.
 * prosemirror-markdown escapes the same, but for `1)` and the leading spaces.
 */
const paragraphMarkdown = (content: InlineNode[] | undefined): string =>
  inlineMarkdown(content)
    .split("\\\n")
    .map((line) =>
      line
        .replace(/^[ \t]+/, (lead) => lead.replace(/ /g, "&#32;").replace(/\t/g, "&#9;"))
        .replace(/^[-+>=]/, "\\$&")
        .replace(/^#{1,6}(\s|$)/, "\\$&")
        .replace(/^(\d{1,9})([.)])(\s|$)/, "$1\\$2$3"),
    )
    .join("\\\n");

const markOpen = (mark: Mark): string =>
  mark.type === "bold"
    ? "**"
    : mark.type === "italic"
      ? "_"
      : mark.type === "strike"
        ? "~~"
        : mark.type === "code"
          ? "`"
          : "[";

/**
 * A link's address as a Markdown destination: `(`, `)` and `"` escaped, as prosemirror-markdown
 * writes them, and a space, `<` and `>`, which would end it, percent-encoded.
 */
const linkDestination = (href: string) =>
  href.replace(/[()"]/g, "\\$&").replace(/[ <>]/g, (c) => encodeURIComponent(c));

const markClose = (mark: Mark): string =>
  mark.type === "link" ? `](${linkDestination(mark.attrs.href)})` : markOpen(mark);

function inlineMarkdown(content: InlineNode[] | undefined): string {
  return (content ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "\\\n";
      if (node.type === "reference")
        return `[${escapeText(inlineText(node))}](${citeLink(node.attrs)})`;
      const marks = node.marks ?? [];
      const code = marks.some((m) => m.type === "code");
      const body = code ? node.text : escapeText(node.text);
      return `${marks.map(markOpen).join("")}${body}${[...marks].reverse().map(markClose).join("")}`;
    })
    .join("");
}

function listMarkdown(list: ListNode, indent: string): string {
  const start = list.type === "orderedList" ? (list.attrs.start ?? 1) : 1;
  return list.content
    .map((item, i) => {
      const bullet = list.type === "orderedList" ? `${start + i}. ` : "- ";
      const pad = `${indent}${" ".repeat(bullet.length)}`;
      return item.content
        .map((child, j) => {
          if (child.type === "paragraph")
            return `${j === 0 ? `${indent}${bullet}` : pad}${paragraphMarkdown(child.content)}`;
          return listMarkdown(child, pad);
        })
        .join("\n");
    })
    .join("\n");
}

function tableMarkdown(table: TableNode): string {
  const cell = (c: CellNode) =>
    c.content
      .map((p) => inlineMarkdown(p.content))
      .join(" ")
      .replace(/\n/g, " ");
  const rows = table.content.map((row) => `| ${row.content.map(cell).join(" | ")} |`);
  const width = table.content[0]?.content.length ?? 0;
  if (rows.length === 0 || width === 0) return "";
  const rule = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [rows[0], rule, ...rows.slice(1)].join("\n");
}

function blockMarkdown(block: BlockNode): string {
  switch (block.type) {
    case "paragraph":
      return paragraphMarkdown(block.content);
    case "heading":
      return `${"#".repeat(block.attrs.level)} ${inlineMarkdown(block.content)}`;
    case "table":
      return tableMarkdown(block);
    default:
      return listMarkdown(block, "");
  }
}

/**
 * The page as Markdown, the text a revision's hash is taken over and a frozen Version's File holds:
 * its blocks, then a list of what it cites, each by its link and quoted text, so the hash covers
 * every citation and every quote.
 */
export function renderPageText(doc: PageDoc): string {
  const body = doc.content.map(blockMarkdown).join("\n\n");
  const cited = referencesOf(doc).map(
    (r, i) =>
      `${i + 1}. ${escapeText(inlineText({ type: "reference", attrs: r.attrs }))}: ${citeLink(r.attrs)}${
        r.attrs.quote === null || r.attrs.unavailable ? "" : ` "${r.attrs.quote}"`
      }`,
  );
  return cited.length === 0 ? `${body}\n` : `${body}\n\n## References\n\n${cited.join("\n")}\n`;
}

// Changes ------------------------------------------------------------------------------------------

export interface DiffSegment {
  op: "equal" | "insert" | "delete";
  text: string;
}

export interface BlockChange {
  block_id: string;
  change: "added" | "removed" | "changed";
  segments: DiffSegment[];
}

const tokens = (text: string): string[] => text.match(/\s+|[^\s]+/g) ?? [];

/** The most token pairs the word diff compares before it shows a block as replaced whole. */
const DIFF_CELLS = 250_000;

/** The longest common run of `a[i..]` and `b[j..]` for every `i` and `j`, row by row. */
function lcsTable(a: string[], b: string[]): (i: number, j: number) => number {
  const width = b.length + 1;
  const table = new Int32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
  return (i, j) => table[i * width + j] ?? 0;
}

/** A word-level diff of two texts, by the longest common run of tokens. */
export function wordDiff(before: string, after: string): DiffSegment[] {
  const a = tokens(before);
  const b = tokens(after);
  if (a.length * b.length > DIFF_CELLS)
    return merged([
      { op: "delete", text: before },
      { op: "insert", text: after },
    ]);
  const lcs = lcsTable(a, b);
  const out: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const ai = a[i];
    const bj = b[j];
    if (ai !== undefined && ai === bj) {
      out.push({ op: "equal", text: ai });
      i++;
      j++;
    } else if (bj !== undefined && (ai === undefined || lcs(i, j + 1) >= lcs(i + 1, j))) {
      out.push({ op: "insert", text: bj });
      j++;
    } else {
      out.push({ op: "delete", text: ai ?? "" });
      i++;
    }
  }
  return grouped(out);
}

/**
 * Reads a diff as a person would: a space the two texts share between two changes joins the change,
 * and each run of changes between shared words shows what was taken out, then what was put in.
 */
function grouped(segments: DiffSegment[]): DiffSegment[] {
  const loose = segments.map((s, i) => {
    const between = segments[i - 1]?.op !== "equal" && segments[i + 1]?.op !== "equal";
    return s.op === "equal" && /^\s+$/.test(s.text) && i > 0 && i < segments.length - 1 && between
      ? [
          { op: "delete" as const, text: s.text },
          { op: "insert" as const, text: s.text },
        ]
      : [s];
  });
  const out: DiffSegment[] = [];
  let run: DiffSegment[] = [];
  const flush = () => {
    for (const op of ["delete", "insert"] as const)
      out.push({
        op,
        text: run
          .filter((s) => s.op === op)
          .map((s) => s.text)
          .join(""),
      });
    run = [];
  };
  for (const s of loose.flat()) {
    if (s.op === "equal") {
      flush();
      out.push(s);
    } else run.push(s);
  }
  flush();
  return merged(out);
}

function merged(segments: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const s of segments) {
    if (s.text === "") continue;
    const last = out[out.length - 1];
    if (last?.op === s.op) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/**
 * What changed from one revision to the next, block by block in the later one's order, a removed
 * block after the one it followed: added, removed, or changed with its word diff. Unchanged blocks
 * are left out. From nothing, every block is added.
 */
export function pageChanges(before: PageDoc | null, after: PageDoc): BlockChange[] {
  const old = before ? blockTexts(before) : new Map<string, string>();
  const now = blockTexts(after);
  const out: BlockChange[] = [];
  const removedAfter = new Map<string, string[]>();
  let previous = "";
  for (const id of old.keys()) {
    if (now.has(id)) previous = id;
    else removedAfter.set(previous, [...(removedAfter.get(previous) ?? []), id]);
  }
  const removed = (after: string) =>
    (removedAfter.get(after) ?? []).map(
      (id): BlockChange => ({
        block_id: id,
        change: "removed",
        segments: [{ op: "delete", text: old.get(id) ?? "" }],
      }),
    );
  out.push(...removed(""));
  for (const [id, text] of now) {
    const was = old.get(id);
    if (was === undefined)
      out.push({ block_id: id, change: "added", segments: [{ op: "insert", text }] });
    else if (was !== text)
      out.push({ block_id: id, change: "changed", segments: wordDiff(was, text) });
    out.push(...removed(id));
  }
  return out;
}

// Unlinked mentions ---------------------------------------------------------------------------------

/** A name a mention may match, and the key of what it names. */
export interface MentionName {
  name: string;
  key: string;
}

/** Where a name stands in a text, unlinked: its span and the key of what it names. */
export interface Mention {
  start: number;
  end: number;
  key: string;
}

const wordChar = /[\p{L}\p{N}]/u;
const boundary = (text: string, at: number) => !wordChar.test(text[at] ?? "");

/** Every place `name` stands in `lower` as whole words, case already folded. */
function placesOf(lower: string, original: string, name: string): number[] {
  const out: number[] = [];
  for (let at = lower.indexOf(name); at !== -1; at = lower.indexOf(name, at + 1))
    if (boundary(original, at - 1) && boundary(original, at + name.length)) out.push(at);
  return out;
}

/**
 * The unlinked mentions in a text (Obsidian's unlinked mentions, with no model): each place a name
 * stands as whole words, matched exactly but for case, outside every span already linked. A longer
 * name wins over a shorter one it holds, and no two mentions overlap. A text whose case-folding
 * changes its length is matched as typed.
 */
export function findMentions(
  text: string,
  names: readonly MentionName[],
  linked: readonly { start: number; end: number }[] = [],
): Mention[] {
  const folded = text.toLowerCase();
  const lower = folded.length === text.length ? folded : text;
  const taken: { start: number; end: number }[] = [...linked];
  const free = (start: number, end: number) => taken.every((t) => end <= t.start || start >= t.end);
  const found: Mention[] = [];
  const byLength = [...names]
    .map((n) => ({ ...n, name: n.name.trim() }))
    .filter((n) => n.name.length >= 2)
    .sort((a, b) => b.name.length - a.name.length || (a.key < b.key ? -1 : 1));
  for (const n of byLength) {
    const name = lower === text ? n.name : n.name.toLowerCase();
    for (const start of placesOf(lower, text, name)) {
      const end = start + name.length;
      if (!free(start, end)) continue;
      taken.push({ start, end });
      found.push({ start, end, key: n.key });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
