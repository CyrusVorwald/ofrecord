import {
  type AuthorSpan,
  type BlockNode,
  blockTexts,
  type PageDoc,
  type PlacedReference,
  type SpanAuthor,
} from "@ofrecord/schemas";
import { canonical } from "./text.ts";

/**
 * The page rules the server keeps (ADR 0016, sections 2, 4, 5), pure: who wrote which part of a
 * revision, the hash chain's preimage, a suggestion merged onto a newer head, and what a Freeze
 * finds wrong with the references it would freeze.
 */

export interface Author {
  by: SpanAuthor;
  actor_id: string;
}

/** The common prefix and suffix of two strings, the suffix never overlapping the prefix. */
function sharedEnds(a: string, b: string): { prefix: number; suffix: number } {
  const most = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < most && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < most - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  return { prefix, suffix };
}

/** Joins neighbouring spans of the same author, dropping empty ones. */
function joined(spans: AuthorSpan[]): AuthorSpan[] {
  const out: AuthorSpan[] = [];
  for (const span of spans) {
    if (span.end <= span.start) continue;
    const last = out[out.length - 1];
    if (last && last.end === span.start && last.by === span.by && last.actor_id === span.actor_id)
      last.end = span.end;
    else out.push({ ...span });
  }
  return out;
}

/** One block's spans after its text went from `before` to `after`, the change written by `author`. */
function blockSpans(
  blockId: string,
  old: AuthorSpan[],
  before: string,
  after: string,
  author: Author,
): AuthorSpan[] {
  if (before === after) return old;
  const { prefix, suffix } = sharedEnds(before, after);
  const shift = after.length - before.length;
  const kept: AuthorSpan[] = [];
  for (const span of old) {
    // The part of an old span in the unchanged head stays; the part in the unchanged tail moves.
    if (span.start < prefix) kept.push({ ...span, end: Math.min(span.end, prefix) });
    const tail = before.length - suffix;
    if (span.end > tail)
      kept.push({ ...span, start: Math.max(span.start, tail) + shift, end: span.end + shift });
  }
  const written = { block_id: blockId, start: prefix, end: after.length - suffix, ...author };
  return joined([...kept, written].sort((x, y) => x.start - y.start));
}

/**
 * The author spans of a new revision, worked out once, at the save, from the revision it was based
 * on: a block whose text is unchanged keeps its spans; a changed block keeps those of its unchanged
 * head and tail, and the rest is the saver's. A new block is the saver's whole. Spans tile each
 * block's text exactly, in order.
 */
export function spansAfter(
  base: { doc: PageDoc; spans: AuthorSpan[] } | null,
  next: PageDoc,
  author: Author,
): AuthorSpan[] {
  const before = base ? blockTexts(base.doc) : new Map<string, string>();
  const byBlock = new Map<string, AuthorSpan[]>();
  for (const span of base?.spans ?? [])
    byBlock.set(span.block_id, [...(byBlock.get(span.block_id) ?? []), span]);
  const out: AuthorSpan[] = [];
  for (const [id, text] of blockTexts(next)) {
    const was = before.get(id);
    out.push(
      ...(was === undefined
        ? joined([{ block_id: id, start: 0, end: text.length, ...author }])
        : blockSpans(id, byBlock.get(id) ?? [], was, text, author)),
    );
  }
  return out;
}

type Spanned = { doc: PageDoc; spans: AuthorSpan[] };

/** Each block's spans, by block id. */
const spansByBlock = (spans: AuthorSpan[]) => {
  const out = new Map<string, AuthorSpan[]>();
  for (const span of spans) out.set(span.block_id, [...(out.get(span.block_id) ?? []), span]);
  return out;
};

/**
 * The spans of a text reached by several hands in turn (a suggestion as made, then the writer's
 * amendments to it), each step's change credited to its own author: `spansAfter` folded.
 */
export function spansThrough(
  base: Spanned | null,
  steps: readonly { doc: PageDoc; author: Author }[],
): Spanned {
  let at: Spanned | null = base;
  for (const step of steps) at = { doc: step.doc, spans: spansAfter(at, step.doc, step.author) };
  return at ?? { doc: { type: "doc", content: [] }, spans: [] };
}

/**
 * The spans of a suggestion merged onto a newer head (`mergeBlocks`), so one save that mixes the
 * writer's text with a sent Draft's credits each passage to who wrote it: a block as the head has it
 * keeps the head's spans, a block as the suggestion has it keeps the suggestion's (worked out from
 * its base by `spansThrough`), and any other text is diffed against the head and credited to
 * `author`. Spans tile every block exactly, as `spansAfter`'s do.
 */
export function spansOfMerge(input: {
  head: Spanned | null;
  theirs: Spanned;
  merged: PageDoc;
  author: Author;
}): AuthorSpan[] {
  const headTexts = input.head ? blockTexts(input.head.doc) : new Map<string, string>();
  const theirTexts = blockTexts(input.theirs.doc);
  const headSpans = spansByBlock(input.head?.spans ?? []);
  const theirSpans = spansByBlock(input.theirs.spans);
  const out: AuthorSpan[] = [];
  for (const [id, text] of blockTexts(input.merged)) {
    const was = headTexts.get(id);
    if (was === text) out.push(...(headSpans.get(id) ?? []));
    else if (theirTexts.get(id) === text) out.push(...(theirSpans.get(id) ?? []));
    else
      out.push(
        ...(was === undefined
          ? joined([{ block_id: id, start: 0, end: text.length, ...input.author }])
          : blockSpans(id, headSpans.get(id) ?? [], was, text, input.author)),
      );
  }
  return out;
}

/** What a revision's hash is taken over: the previous hash, its text's hash, and its spans. */
export const revisionPreimage = (previousHash: string, textHash: string, spans: AuthorSpan[]) =>
  `${previousHash}\n${textHash}\n${canonical(spans)}`;

/** The top-level blocks of a page by id, in order. */
const byId = (doc: PageDoc) => new Map(doc.content.map((b) => [b.attrs.id ?? "", b]));
const same = (a: BlockNode | undefined, b: BlockNode | undefined) =>
  a !== undefined && b !== undefined && canonical(a) === canonical(b);

export type Merged = { doc: PageDoc } | { conflicts: string[] };

/** The block ids `side` changed or removed against `base`. */
function touched(base: Map<string, BlockNode>, side: Map<string, BlockNode>): Set<string> {
  return new Set([...base.keys()].filter((id) => !same(base.get(id), side.get(id))));
}

/**
 * A suggestion made against `base`, carried onto a `head` the writer has since saved, block by
 * block, as a merge that never loses text: each top-level block the suggestion changed, removed, or
 * added is applied to the head where the head left that block as it was; a block both changed
 * differently is a conflict, and nothing is merged.
 */
export function mergeBlocks(base: PageDoc, head: PageDoc, theirs: PageDoc): Merged {
  if (canonical(head) === canonical(base)) return { doc: theirs };
  if (canonical(theirs) === canonical(base)) return { doc: head };
  const [b, h, t] = [byId(base), byId(head), byId(theirs)];
  const ours = touched(b, h);
  const conflicts = [...touched(b, t)].filter(
    (id) => ours.has(id) && !(same(h.get(id), t.get(id)) || (!h.has(id) && !t.has(id))),
  );
  if (conflicts.length > 0) return { conflicts };
  // Start from the head; take the suggestion's version of what it changed, drop what it removed.
  let result: BlockNode[] = head.content
    .filter((block) => {
      const id = block.attrs.id ?? "";
      return !(b.has(id) && !t.has(id));
    })
    .map((block) => {
      const id = block.attrs.id ?? "";
      return b.has(id) && !same(b.get(id), t.get(id)) ? (t.get(id) as BlockNode) : block;
    });
  // Then each block it added, after the nearest block before it that the result still holds.
  theirs.content.forEach((block, i) => {
    const id = block.attrs.id ?? "";
    if (b.has(id) || h.has(id)) return;
    const before = theirs.content
      .slice(0, i)
      .map((x) => x.attrs.id ?? "")
      .reverse()
      .find((prior) => result.some((r) => r.attrs.id === prior));
    const at = before === undefined ? 0 : result.findIndex((r) => r.attrs.id === before) + 1;
    result = [...result.slice(0, at), block, ...result.slice(at)];
  });
  return { doc: { type: "doc", content: result } };
}

/** How a reference stands when a page is frozen, as the service resolved it under the freezer. */
export type Resolution =
  | { resolves: true; label: string; spanHash: string | null }
  | { resolves: false; label: string | null };

export interface FreezeFinding {
  code: "reference-unresolved" | "quote-changed" | "quote-missing";
  reference_id: string;
  block_id: string;
  message: string;
}

const named = (label: string | null) => label ?? "A source you cannot read";

/**
 * What stops a page from being frozen (ADR 0016, section 5): a reference that does not resolve, a
 * quote whose hash no longer equals the cited span's, or a span cited with no quote. Empty when it
 * may be frozen. `quoteHash` is the stored hash of each reference's quote.
 */
export function freezeFindings(
  references: (PlacedReference & { quoteHash: string | null })[],
  resolved: ReadonlyMap<string, Resolution>,
): FreezeFinding[] {
  const out: FreezeFinding[] = [];
  for (const r of references) {
    const at = { reference_id: r.attrs.id, block_id: r.block_id };
    const found = resolved.get(r.attrs.id) ?? { resolves: false, label: null };
    if (!found.resolves) {
      out.push({
        ...at,
        code: "reference-unresolved",
        message: `${named(found.label)} cannot be found as it was cited.`,
      });
      continue;
    }
    const spanned = r.attrs.target_start !== null;
    if (spanned && r.quoteHash === null)
      out.push({
        ...at,
        code: "quote-missing",
        message: `The quote from ${found.label} is missing.`,
      });
    else if (spanned && r.quoteHash !== found.spanHash)
      out.push({
        ...at,
        code: "quote-changed",
        message: `The quote from ${found.label} no longer matches what it cites.`,
      });
  }
  return out;
}
