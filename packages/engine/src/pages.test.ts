import {
  type AuthorSpan,
  blockTexts,
  type PageDoc,
  type ParagraphNode,
  type ReferenceAttrs,
  referencesOf,
} from "@ofrecord/schemas";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Author,
  freezeFindings,
  mergeBlocks,
  type Resolution,
  revisionPreimage,
  spansAfter,
  spansOfMerge,
  spansThrough,
} from "./pages.ts";
import { canonical } from "./text.ts";

/** Runs a property, failing the test with its counterexample. */
function holds<T extends [unknown, ...unknown[]]>(
  property: fc.IProperty<T>,
  params?: fc.Parameters<T>,
): void {
  const run = fc.check(property, params);
  expect(run.failed, fc.defaultReportMessage(run) ?? "").toBe(false);
}

/** Whether every block left as it was keeps exactly its spans. */
function keepsUnchanged(
  base: { doc: PageDoc; spans: AuthorSpan[] } | null,
  doc: PageDoc,
  spans: AuthorSpan[],
): boolean {
  if (!base) return true;
  const before = blockTexts(base.doc);
  const of = (list: AuthorSpan[], id: string) => canonical(list.filter((s) => s.block_id === id));
  return [...blockTexts(doc)].every(
    ([id, text]) => before.get(id) !== text || of(spans, id) === of(base.spans, id),
  );
}

const rowan: Author = { by: "person", actor_id: "rowan" };
const riley: Author = { by: "person", actor_id: "riley" };
const assistant: Author = { by: "assistant", actor_id: "rowan" };

const para = (id: string, text: string): ParagraphNode => ({
  type: "paragraph",
  attrs: { id },
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
const page = (...blocks: [string, string][]): PageDoc => ({
  type: "doc",
  content: blocks.map(([id, text]) => para(id, text)),
});

/** Whether the spans tile every block's text exactly: in order, touching, covering it all. */
function tiles(doc: PageDoc, spans: AuthorSpan[]): boolean {
  for (const [id, text] of blockTexts(doc)) {
    const mine = spans.filter((s) => s.block_id === id);
    let at = 0;
    for (const s of mine) {
      if (s.start !== at || s.end <= s.start) return false;
      at = s.end;
    }
    if (at !== text.length) return false;
  }
  return spans.every((s) => blockTexts(doc).has(s.block_id));
}

describe("author spans", () => {
  it("gives a new page's text to its writer", () => {
    expect(spansAfter(null, page(["a", "Budget"]), rowan)).toEqual([
      { block_id: "a", start: 0, end: 6, by: "person", actor_id: "rowan" },
    ]);
  });

  it("keeps the spans of an unchanged block and of a changed block's head and tail", () => {
    const first = spansAfter(null, page(["a", "one quote short"], ["b", "kept"]), rowan);
    const second = spansAfter(
      { doc: page(["a", "one quote short"], ["b", "kept"]), spans: first },
      page(["a", "one second quote short"], ["b", "kept"]),
      riley,
    );
    expect(second).toEqual([
      { block_id: "a", start: 0, end: 4, by: "person", actor_id: "rowan" },
      { block_id: "a", start: 4, end: 11, by: "person", actor_id: "riley" },
      { block_id: "a", start: 11, end: 22, by: "person", actor_id: "rowan" },
      { block_id: "b", start: 0, end: 4, by: "person", actor_id: "rowan" },
    ]);
  });

  it("keeps the assistant's span apart from the person's", () => {
    const first = spansAfter(null, page(["a", "Drafted"]), assistant);
    const next = spansAfter(
      { doc: page(["a", "Drafted"]), spans: first },
      page(["a", "Drafted, edited"]),
      rowan,
    );
    expect(next.map((s) => s.by)).toEqual(["assistant", "person"]);
  });

  it("tiles every block's text after any sequence of edits by anyone (property)", () => {
    const text = fc.string({ maxLength: 12 });
    const docArb = fc
      .array(fc.tuple(fc.constantFrom("a", "b", "c", "d"), text), { maxLength: 4 })
      .map((blocks) => page(...[...new Map(blocks)]));
    const authorArb = fc.constantFrom(rowan, riley, assistant);
    holds(
      fc.property(
        fc.array(fc.tuple(docArb, authorArb), { minLength: 1, maxLength: 6 }),
        (steps) => {
          let base: { doc: PageDoc; spans: AuthorSpan[] } | null = null;
          for (const [doc, author] of steps) {
            const spans = spansAfter(base, doc, author);
            if (!tiles(doc, spans) || !keepsUnchanged(base, doc, spans)) return false;
            base = { doc, spans };
          }
          return true;
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("credits only the changed middle to the saver (property)", () => {
    holds(
      fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (head, old, now, tail) => {
        const before = page(["a", `${head}${old}${tail}`]);
        const after = page(["a", `${head}${now}${tail}`]);
        const spans = spansAfter(
          { doc: before, spans: spansAfter(null, before, rowan) },
          after,
          riley,
        );
        const riley_ = spans
          .filter((s) => s.actor_id === "riley")
          .reduce((n, s) => n + s.end - s.start, 0);
        return riley_ <= now.length;
      }),
      { numRuns: 2_000 },
    );
  });
});

describe("a suggestion carried onto a newer head", () => {
  const base = page(["a", "One"], ["b", "Two"], ["c", "Three"]);

  it("takes the suggestion whole when the head did not move, and the head when it suggests nothing", () => {
    const theirs = page(["a", "One!"], ["b", "Two"]);
    expect(mergeBlocks(base, base, theirs)).toEqual({ doc: theirs });
    const head = page(["a", "One"], ["b", "Two?"], ["c", "Three"]);
    expect(mergeBlocks(base, head, base)).toEqual({ doc: head });
  });

  it("applies what the suggestion changed where the writer left it, and adds its new blocks", () => {
    const head = page(["a", "One"], ["b", "Two, written on"], ["c", "Three"]);
    const theirs = page(["a", "One, suggested"], ["n", "New"], ["b", "Two"]);
    expect(mergeBlocks(base, head, theirs)).toEqual({
      doc: page(["a", "One, suggested"], ["n", "New"], ["b", "Two, written on"]),
    });
  });

  it("refuses when both changed one block differently, naming it", () => {
    const head = page(["a", "One by the writer"], ["b", "Two"], ["c", "Three"]);
    const theirs = page(["a", "One by the suggester"], ["b", "Two"], ["c", "Three"]);
    expect(mergeBlocks(base, head, theirs)).toEqual({ conflicts: ["a"] });
  });

  it("never loses the text of a block only one side changed (property)", () => {
    const edit = fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: undefined });
    holds(
      fc.property(
        fc.tuple(edit, edit, edit),
        fc.tuple(edit, edit, edit),
        ([ha, hb, hc], [ta, tb, tc]) => {
          const ids = ["a", "b", "c"];
          const texts = ["One", "Two", "Three"];
          const side = (edits: (string | undefined)[]) =>
            page(...ids.map((id, i): [string, string] => [id, edits[i] ?? (texts[i] as string)]));
          const head = side([ha, hb, hc]);
          const theirs = side([ta, tb, tc]);
          const merged = mergeBlocks(base, head, theirs);
          if ("conflicts" in merged)
            return merged.conflicts.every((id) => {
              const i = ids.indexOf(id);
              return [ha, hb, hc][i] !== undefined && [ta, tb, tc][i] !== undefined;
            });
          const out = blockTexts(merged.doc);
          return ids.every((id, i) => {
            const h = [ha, hb, hc][i];
            const t = [ta, tb, tc][i];
            const expected = t ?? h ?? texts[i];
            return h !== undefined && t !== undefined
              ? out.get(id) === h
              : out.get(id) === expected;
          });
        },
      ),
      { numRuns: 2_000 },
    );
  });
});

describe("what stops a Freeze", () => {
  const ref = (over: Partial<ReferenceAttrs> = {}): ReferenceAttrs => ({
    id: "r1",
    target_kind: "policy_version",
    target_id: "p",
    target_version: 3,
    target_block_id: null,
    target_start: 0,
    target_end: 5,
    quote: "Rules",
    label: "Procurement policy, version 3",
    ...over,
  });
  const placed = (attrs: ReferenceAttrs, quoteHash: string | null) => ({
    attrs,
    block_id: "b1",
    start: 0,
    end: attrs.label.length,
    quoteHash,
  });
  const ok = (spanHash: string | null): Resolution => ({
    resolves: true,
    label: "Procurement policy, version 3",
    spanHash,
  });

  it("finds nothing when every reference resolves and every quote equals its span", () => {
    expect(freezeFindings([placed(ref(), "h")], new Map([["r1", ok("h")]]))).toEqual([]);
    const whole = ref({ target_start: null, target_end: null, quote: null });
    expect(freezeFindings([placed(whole, null)], new Map([["r1", ok(null)]]))).toEqual([]);
  });

  it("names a reference that does not resolve, without the name of what the reader cannot read", () => {
    expect(
      freezeFindings([placed(ref(), "h")], new Map([["r1", { resolves: false, label: null }]])),
    ).toEqual([
      {
        code: "reference-unresolved",
        reference_id: "r1",
        block_id: "b1",
        message: "A source you cannot read cannot be found as it was cited.",
      },
    ]);
  });

  it("names a quote that no longer equals what it cites", () => {
    expect(freezeFindings([placed(ref(), "old")], new Map([["r1", ok("new")]]))[0]).toMatchObject({
      code: "quote-changed",
      message: "The quote from Procurement policy, version 3 no longer matches what it cites.",
    });
  });

  it("passes exactly when every reference resolves with its quote's hash (property)", () => {
    holds(
      fc.property(
        fc.array(
          fc.record({
            resolves: fc.boolean(),
            spanned: fc.boolean(),
            quote: fc.constantFrom("x", "y"),
            span: fc.constantFrom("x", "y"),
          }),
          { maxLength: 6 },
        ),
        (rows) => {
          const refs = rows.map((r, i) =>
            placed(
              ref({
                id: `r${i}`,
                ...(r.spanned ? {} : { target_start: null, target_end: null, quote: null }),
              }),
              r.spanned ? r.quote : null,
            ),
          );
          const resolved = new Map(
            rows.map((r, i): [string, Resolution] => [
              `r${i}`,
              r.resolves ? ok(r.spanned ? r.span : null) : { resolves: false, label: null },
            ]),
          );
          const clean = rows.every((r) => r.resolves && (!r.spanned || r.quote === r.span));
          return (freezeFindings(refs, resolved).length === 0) === clean;
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("reads the references of a page in order", () => {
    const doc: PageDoc = {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { id: "b1" }, content: [{ type: "reference", attrs: ref() }] },
      ],
    };
    expect(referencesOf(doc).map((r) => r.attrs.id)).toEqual(["r1"]);
  });
});

describe("the page rules, at their edges", () => {
  const span = (start: number, end: number, who = rowan) => ({ block_id: "a", start, end, ...who });

  it("hashes the previous hash, the text's hash, and the spans in canonical form", () => {
    expect(revisionPreimage("p", "t", [span(0, 1)])).toBe(
      'p\nt\n[{"actor_id":"rowan","block_id":"a","by":"person","end":1,"start":0}]',
    );
  });

  it("joins the writer's spans and keeps an insert at the very start and end apart", () => {
    const base = { doc: page(["a", "abc"]), spans: [span(0, 3)] };
    expect(spansAfter(base, page(["a", "abcd"]), rowan)).toEqual([span(0, 4)]);
    expect(spansAfter(base, page(["a", "Xabc"]), riley)).toEqual([span(0, 1, riley), span(1, 4)]);
    expect(spansAfter(base, page(["a", "abcX"]), riley)).toEqual([span(0, 3), span(3, 4, riley)]);
    expect(spansAfter(base, page(["a", "ac"]), riley)).toEqual([span(0, 2)]);
    expect(spansAfter(base, page(["a", "aXc"]), riley)).toEqual([
      span(0, 1),
      span(1, 2, riley),
      span(2, 3),
    ]);
    expect(spansAfter(base, page(["a", "abc"]), riley)).toEqual([span(0, 3)]);
  });

  it("keeps a span that straddles both ends of a change in two parts", () => {
    const base = { doc: page(["a", "abcde"]), spans: [span(0, 5)] };
    expect(spansAfter(base, page(["a", "abXde"]), riley)).toEqual([
      span(0, 2),
      span(2, 3, riley),
      span(3, 5),
    ]);
  });

  const base = page(["a", "One"], ["b", "Two"], ["c", "Three"]);

  it("merges a block both removed, and both changed alike, with no conflict", () => {
    const gone = page(["a", "One"], ["c", "Three"]);
    expect(mergeBlocks(base, gone, page(["a", "One!"], ["c", "Three"]))).toEqual({
      doc: page(["a", "One!"], ["c", "Three"]),
    });
    const alike = page(["a", "Uno"], ["b", "Two"], ["c", "Three"]);
    expect(mergeBlocks(base, page(["a", "Uno"], ["b", "Two"], ["c", "Three!"]), alike)).toEqual({
      doc: page(["a", "Uno"], ["b", "Two"], ["c", "Three!"]),
    });
  });

  it("puts a block added first at the start, and one added after a block the writer removed after the nearest kept", () => {
    const head = page(["a", "One"], ["c", "Three"], ["d", "Four"]);
    const theirs = page(["n", "New"], ["a", "One"], ["b", "Two"], ["m", "Mid"], ["c", "Three"]);
    expect(mergeBlocks(base, head, theirs)).toEqual({
      doc: page(["n", "New"], ["a", "One"], ["m", "Mid"], ["c", "Three"], ["d", "Four"]),
    });
  });

  it("refuses a block the writer removed and the suggestion changed", () => {
    expect(
      mergeBlocks(
        base,
        page(["a", "One"], ["c", "Three!"]),
        page(["a", "One"], ["b", "Two!"], ["c", "Three"]),
      ),
    ).toEqual({ conflicts: ["b"] });
  });

  it("names a span cited with no quote, and a reference with no resolution at all", () => {
    const attrs: ReferenceAttrs = {
      id: "r1",
      target_kind: "policy_version",
      target_id: "p",
      target_version: 1,
      target_block_id: null,
      target_start: 0,
      target_end: 3,
      quote: null,
      label: "Policy, version 1",
    };
    const placed = { attrs, block_id: "b", start: 0, end: 1, quoteHash: null };
    expect(
      freezeFindings(
        [placed],
        new Map([["r1", { resolves: true, label: "Policy, version 1", spanHash: "x" }]]),
      ),
    ).toEqual([
      {
        code: "quote-missing",
        reference_id: "r1",
        block_id: "b",
        message: "The quote from Policy, version 1 is missing.",
      },
    ]);
    expect(freezeFindings([placed], new Map())[0]?.code).toBe("reference-unresolved");
  });
});

describe("attribution within one save that mixes hands", () => {
  const assistantFor = (id: string): Author => ({ by: "assistant", actor_id: id });

  it("credits a suggestion's text to its suggester, the writer's amendment to the writer, and keeps the head's own", () => {
    const base = {
      doc: page(["a", "One"], ["b", "Two"]),
      spans: spansAfter(null, page(["a", "One"], ["b", "Two"]), rowan),
    };
    const head = page(["a", "One"], ["b", "Two, written on"]);
    const headSpanned = { doc: head, spans: spansAfter(base, head, rowan) };
    const theirs = spansThrough(base, [
      { doc: page(["a", "One, drafted"], ["b", "Two"]), author: assistantFor("rowan") },
      { doc: page(["a", "One, drafted and checked"], ["b", "Two"]), author: riley },
    ]);
    const merged = mergeBlocks(base.doc, head, theirs.doc);
    if ("conflicts" in merged) throw new Error("conflict");
    const spans = spansOfMerge({ head: headSpanned, theirs, merged: merged.doc, author: rowan });
    expect(
      spans.filter((s) => s.block_id === "a").map((s) => [s.start, s.end, s.by, s.actor_id]),
    ).toEqual([
      [0, 3, "person", "rowan"],
      [3, 12, "assistant", "rowan"],
      [12, 24, "person", "riley"],
    ]);
    expect(spans.filter((s) => s.block_id === "b")).toEqual(
      headSpanned.spans.filter((s) => s.block_id === "b"),
    );
  });

  it("tiles every block exactly, with no overlap, whatever the hands and the merge (property)", () => {
    const text = fc.string({ maxLength: 10 });
    const docArb = fc
      .array(fc.tuple(fc.constantFrom("a", "b", "c"), text), { maxLength: 3 })
      .map((blocks) => page(...[...new Map(blocks)]));
    const author = fc.constantFrom(rowan, riley, assistant);
    holds(
      fc.property(
        docArb,
        docArb,
        fc.array(fc.tuple(docArb, author), { minLength: 1, maxLength: 3 }),
        author,
        (b, h, steps, saver) => {
          const base = { doc: b, spans: spansAfter(null, b, rowan) };
          const head = { doc: h, spans: spansAfter(base, h, rowan) };
          const theirs = spansThrough(
            base,
            steps.map(([doc, who]) => ({ doc, author: who })),
          );
          const merged = mergeBlocks(b, h, theirs.doc);
          if ("conflicts" in merged) return true;
          return tiles(
            merged.doc,
            spansOfMerge({ head, theirs, merged: merged.doc, author: saver }),
          );
        },
      ),
      { numRuns: 3_000 },
    );
  });
});

describe("attribution within one save, at its edges", () => {
  const sp = (block_id: string, start: number, end: number, who: Author = rowan) => ({
    block_id,
    start,
    end,
    ...who,
  });

  it("starts from nothing when there is no base and no step", () => {
    expect(spansThrough(null, [])).toEqual({ doc: { type: "doc", content: [] }, spans: [] });
  });

  it("keeps the head's spans where the head's text stands, and the suggestion's where its text stands", () => {
    const head = { doc: page(["a", "Head"]), spans: [sp("a", 0, 4)] };
    const theirs = {
      doc: page(["a", "Head"], ["b", "Theirs"]),
      spans: [sp("a", 0, 4, riley), sp("b", 0, 6, riley)],
    };
    expect(
      spansOfMerge({
        head,
        theirs,
        merged: page(["a", "Head"], ["b", "Theirs"]),
        author: assistant,
      }),
    ).toEqual([sp("a", 0, 4), sp("b", 0, 6, riley)]);
  });

  it("credits text neither side wrote to the saver, from the head's spans or whole when new", () => {
    const head = { doc: page(["a", "abc"]), spans: [sp("a", 0, 3)] };
    const theirs = { doc: page(["a", "xyz"]), spans: [sp("a", 0, 3, riley)] };
    expect(
      spansOfMerge({ head, theirs, merged: page(["a", "abXc"], ["n", "new"]), author: assistant }),
    ).toEqual([sp("a", 0, 2), sp("a", 2, 3, assistant), sp("a", 3, 4), sp("n", 0, 3, assistant)]);
    expect(
      spansOfMerge({ head: null, theirs, merged: page(["a", "abc"]), author: assistant }),
    ).toEqual([sp("a", 0, 3, assistant)]);
  });
});
