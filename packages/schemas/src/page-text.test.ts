import fc from "fast-check";
import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { commentMarkdown } from "./comment-markdown.ts";
import { blockId, PageDocument } from "./page.ts";
import {
  type BlockNode,
  blockTexts,
  type CiteTarget,
  citationsIn,
  citeLink,
  findMentions,
  type InlineNode,
  isAllowedLink,
  type ListNode,
  type Mark,
  type PageDoc,
  type ParagraphNode,
  pageChanges,
  parseCiteLink,
  type ReferenceAttrs,
  referencesOf,
  renderPageText,
  SOURCE_UNAVAILABLE,
  withBlockIds,
  withoutCiteLinks,
  wordDiff,
  writeCitation,
} from "./page-text.ts";

const POLICY = "0192a7b0-0000-7000-8000-000000000001";
const REF = "0192a7b0-0000-7000-8000-0000000000aa";

const reference = (over: Partial<ReferenceAttrs> = {}): ReferenceAttrs => ({
  id: REF,
  target_kind: "policy_version",
  target_id: POLICY,
  target_version: 3,
  target_block_id: null,
  target_start: 10,
  target_end: 30,
  quote: "two written quotes",
  label: "Procurement policy, version 3",
  ...over,
});

const doc = (): PageDoc => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { id: "h1", level: 1 }, content: [{ type: "text", text: "Risk" }] },
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "The vendor gave " },
        { type: "text", text: "one", marks: [{ type: "bold" }] },
        { type: "text", text: " quote, short of " },
        { type: "reference", attrs: reference() },
        { type: "text", text: "." },
      ],
    },
    {
      type: "bulletList",
      attrs: { id: "l1" },
      content: [
        {
          type: "listItem",
          attrs: { id: "i1" },
          content: [
            {
              type: "paragraph",
              attrs: { id: "p2" },
              content: [{ type: "text", text: "Ask again" }],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      attrs: { id: "t1" },
      content: [
        {
          type: "tableRow",
          attrs: { id: "r1" },
          content: [
            {
              type: "tableHeader",
              attrs: { id: "c1" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p3" },
                  content: [{ type: "text", text: "Vendor" }],
                },
              ],
            },
            {
              type: "tableHeader",
              attrs: { id: "c2" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p4" },
                  content: [{ type: "text", text: "Amount" }],
                },
              ],
            },
          ],
        },
        {
          type: "tableRow",
          attrs: { id: "r2" },
          content: [
            {
              type: "tableCell",
              attrs: { id: "c3" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p5" },
                  content: [{ type: "text", text: "Ferncliff | Co" }],
                },
              ],
            },
            {
              type: "tableCell",
              attrs: { id: "c4" },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "p6" },
                  content: [{ type: "text", text: "1200" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
});

describe("page text", () => {
  it("reads each block's text with a reference as its label", () => {
    expect(blockTexts(doc()).get("p1")).toBe(
      "The vendor gave one quote, short of Procurement policy, version 3.",
    );
  });

  it("places each reference at its label's span in its block", () => {
    const [placed] = referencesOf(doc());
    const text = blockTexts(doc()).get("p1") ?? "";
    expect(placed?.block_id).toBe("p1");
    expect(text.slice(placed?.start, placed?.end)).toBe("Procurement policy, version 3");
  });

  it("renders the page as Markdown, then what it cites with each quote", () => {
    expect(renderPageText(doc())).toBe(
      [
        "# Risk",
        "",
        `The vendor gave **one** quote, short of [Procurement policy, version 3](cite:policy_version/${POLICY}@3#10-30).`,
        "",
        "- Ask again",
        "",
        "| Vendor | Amount |\n| --- | --- |\n| Ferncliff \\| Co | 1200 |",
        "",
        "## References",
        "",
        `1. Procurement policy, version 3: cite:policy_version/${POLICY}@3#10-30 "two written quotes"`,
        "",
      ].join("\n"),
    );
  });

  // A frozen Version's file reads as the page did (schemas B-14): text that would open a block, a
  // heading, list, quote or rule, at the start of a line, is escaped, as prosemirror-markdown does.
  it("escapes what would open a block at the start of a line, so a paragraph stays one", async () => {
    const reader = new MarkdownIt("commonmark");
    const line = fc.stringMatching(/^[-+*>#=1.) \ta<&;!/d]{0,8}$/);
    await fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 3 }), (lines) => {
        const content = lines.flatMap((text, i) => [
          ...(i > 0 ? [{ type: "hardBreak" as const }] : []),
          ...(text ? [{ type: "text" as const, text }] : []),
        ]);
        if (lines.join("").trim() === "") return;
        const page: PageDoc = {
          type: "doc",
          content: [{ type: "paragraph", attrs: { id: "p" }, content }],
        };
        const blocks = reader
          .parse(renderPageText(page), {})
          .filter((t) => t.level === 0)
          .map((t) => t.type);
        expect(blocks).toEqual(["paragraph_open", "paragraph_close"]);
      }),
    );
    const typed = (text: string): PageDoc => ({
      type: "doc",
      content: [{ type: "paragraph", attrs: { id: "p" }, content: [{ type: "text", text }] }],
    });
    expect(renderPageText(typed("# not a heading"))).toBe("\\# not a heading\n");
    expect(renderPageText(typed("1. not a list"))).toBe("1\\. not a list\n");
    expect(renderPageText(typed("2) not a list"))).toBe("2\\) not a list\n");
    expect(renderPageText(typed("<div>raw</div>"))).toBe("\\<div>raw\\</div>\n");
    expect(renderPageText(typed("&copy; 2026"))).toBe("\\&copy; 2026\n");
  });

  it("escapes a link's parentheses and quotes, so the link ends where its address does", () => {
    const linked: PageDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p" },
          content: [
            {
              type: "text",
              text: "spec",
              marks: [{ type: "link", attrs: { href: "https://e.example/a_(b)" } }],
            },
          ],
        },
      ],
    };
    expect(renderPageText(linked)).toBe("[spec](https://e.example/a_\\(b\\))\n");
    const spaced = structuredClone(linked);
    const mark = (spaced.content[0] as ParagraphNode).content?.[0] as { marks: Mark[] };
    mark.marks = [{ type: "link", attrs: { href: "https://e.example/a b<c>" } }];
    expect(renderPageText(spaced)).toBe("[spec](https://e.example/a%20b%3Cc%3E)\n");
  });

  it("renders the same text for the same page, and another for another quote", () => {
    const other = doc();
    const p = other.content[1] as { content: { type: string; attrs?: ReferenceAttrs }[] };
    (p.content[3] as { attrs: ReferenceAttrs }).attrs = reference({ quote: "one quote" });
    expect(renderPageText(doc())).toBe(renderPageText(doc()));
    expect(renderPageText(other)).not.toBe(renderPageText(doc()));
  });

  it("reads an unavailable reference as Source unavailable, never its label", () => {
    const hidden = doc();
    const p = hidden.content[1] as { content: { attrs?: ReferenceAttrs }[] };
    (p.content[3] as { attrs: ReferenceAttrs }).attrs = reference({
      unavailable: true,
      label: "x",
      quote: null,
    });
    expect(blockTexts(hidden).get("p1")).toContain(SOURCE_UNAVAILABLE);
    expect(renderPageText(hidden)).not.toContain('"two written quotes"');
  });

  it("gives every block an id and names the ids that repeat", () => {
    let n = 0;
    const filled = withBlockIds(
      {
        type: "doc",
        content: [
          { type: "paragraph", attrs: {} },
          { type: "paragraph", attrs: { id: "same" } },
          { type: "paragraph", attrs: { id: "same" } },
        ],
      },
      () => `new${++n}`,
    );
    expect(filled.doc.content.map((b) => b.attrs.id)).toEqual(["new1", "same", "same"]);
    expect(filled.repeated).toEqual(["same"]);
  });
});

describe("cite links", () => {
  const target: CiteTarget = {
    target_kind: "document_version",
    target_id: POLICY,
    target_version: 2,
    target_block_id: null,
    target_start: 4,
    target_end: 9,
  };

  it("round-trips every part a link may name", () => {
    expect(parseCiteLink(citeLink(target))).toEqual(target);
    const block = {
      ...target,
      target_kind: "page_block" as const,
      target_block_id: "p1",
      target_start: null,
      target_end: null,
    };
    expect(parseCiteLink(citeLink(block))).toEqual(block);
  });

  // One case rule for an id, as a mention's: read in either case, kept in lower case.
  it("reads an id in upper case and keeps it in lower case", () => {
    expect(parseCiteLink(`cite:document_version/${POLICY.toUpperCase()}`)?.target_id).toBe(POLICY);
    expect(parseCiteLink(`CITE:document_version/${POLICY}`)).toBeNull();
  });

  it("refuses a link it cannot cite", () => {
    expect(parseCiteLink(`cite:policy_version/${POLICY}#9-4`)).toBeNull();
    expect(parseCiteLink(`cite:page_block/${POLICY}`)).toBeNull();
    expect(parseCiteLink(`cite:decision/${POLICY}/p1`)).toBeNull();
    expect(parseCiteLink("cite:folder/x")).toBeNull();
    expect(parseCiteLink(`cite:policy_version/${POLICY}#5-5`)).toBeNull();
  });

  it("finds a citation at the very start of a text, and none escaped there", () => {
    const link = writeCitation("Quote", target);
    expect(citationsIn(link).map((c) => c.start)).toEqual([0]);
    expect(citationsIn(`\\${link}`)).toEqual([]);
  });

  it("finds the citations written in a comment, with their spans and labels", () => {
    const text = `See ${writeCitation("Quote [v2]", target)} and \\[not](cite:decision/${POLICY}).`;
    const [found, ...rest] = citationsIn(text);
    expect(rest).toEqual([]);
    expect(found?.label).toBe("Quote [v2]");
    expect(text.slice(found?.start, found?.end)).toBe(writeCitation("Quote [v2]", target));
    expect(withoutCiteLinks(text)).toBe(`See Quote [v2] and \\[not](cite:decision/${POLICY}).`);
  });
});

// The Markdown a revision's hash and a frozen Version's file hold, one small page per node and
// mark, so a change to how any of them renders is a reviewed change to this table (schemas T-5).
describe("the page's Markdown, node by node", () => {
  const text = (t: string, marks?: Mark[]) => ({
    type: "text" as const,
    text: t,
    ...(marks ? { marks } : {}),
  });
  const para = (...content: InlineNode[]): ParagraphNode => ({
    type: "paragraph",
    attrs: { id: "p" },
    content,
  });
  const page = (...content: BlockNode[]): PageDoc => ({ type: "doc", content });
  const item = (...content: (ParagraphNode | ListNode)[]) => ({
    type: "listItem" as const,
    attrs: {},
    content,
  });
  it.each<[string, PageDoc, string]>([
    ["italic", page(para(text("a", [{ type: "italic" }]))), "_a_\n"],
    ["strike", page(para(text("a", [{ type: "strike" }]))), "~~a~~\n"],
    ["code, unescaped", page(para(text("a*b", [{ type: "code" }]))), "`a*b`\n"],
    [
      "code inside bold",
      page(para(text("x_y", [{ type: "bold" }, { type: "code" }]))),
      "**`x_y`**\n",
    ],
    [
      "a link",
      page(para(text("spec", [{ type: "link", attrs: { href: "https://e.example/a" } }]))),
      "[spec](https://e.example/a)\n",
    ],
    ["a hard break", page(para(text("a"), { type: "hardBreak" }, text("b"))), "a\\\nb\n"],
    [
      "an ordered list from 3",
      page({
        type: "orderedList",
        attrs: { start: 3 },
        content: [item(para(text("c"))), item(para(text("d")))],
      }),
      "3. c\n4. d\n",
    ],
    [
      "a nested list",
      page({
        type: "bulletList",
        attrs: {},
        content: [
          item(para(text("a")), {
            type: "bulletList",
            attrs: {},
            content: [item(para(text("b")))],
          }),
        ],
      }),
      "- a\n  - b\n",
    ],
    ["an empty table", page({ type: "table", attrs: {}, content: [] }), "\n"],
    ["a page without references", page(para(text("a"))), "a\n"],
  ])("%s", (_, doc, markdown) => {
    expect(renderPageText(doc)).toBe(markdown);
  });

  it("lists an unavailable reference without its quote", () => {
    const hidden = page(
      para({ type: "reference", attrs: reference({ unavailable: true, quote: "kept back" }) }),
    );
    expect(renderPageText(hidden)).toBe(
      `[${SOURCE_UNAVAILABLE}](cite:policy_version/${POLICY}@3#10-30)\n\n## References\n\n1. ${SOURCE_UNAVAILABLE}: cite:policy_version/${POLICY}@3#10-30\n`,
    );
  });
});

describe("changes between revisions", () => {
  it("diffs words, keeping what both share", () => {
    expect(wordDiff("one quote short", "two quotes short")).toEqual([
      { op: "delete", text: "one quote" },
      { op: "insert", text: "two quotes" },
      { op: "equal", text: " short" },
    ]);
  });

  // The shown change gives back both texts, and keeps no more in common than the two share.
  it("gives back both texts, the shared words no more than their longest common run", async () => {
    const words = fc.array(fc.constantFrom("a", "b", "c", " ", "  "), { maxLength: 8 });
    const lcs = (a: string[], b: string[]): number =>
      a.length === 0 || b.length === 0
        ? 0
        : a[0] === b[0]
          ? 1 + lcs(a.slice(1), b.slice(1))
          : Math.max(lcs(a.slice(1), b), lcs(a, b.slice(1)));
    const tokens = (t: string) => t.match(/\s+|[^\s]+/g) ?? [];
    await fc.assert(
      fc.property(words, words, (x, y) => {
        const [before, after] = [x.join(""), y.join("")];
        const diff = wordDiff(before, after);
        const joined = (ops: string[]) =>
          diff
            .filter((d) => ops.includes(d.op))
            .map((d) => d.text)
            .join("");
        expect(joined(["equal", "delete"])).toBe(before);
        expect(joined(["equal", "insert"])).toBe(after);
        const shared = diff.filter((d) => d.op === "equal").flatMap((d) => tokens(d.text)).length;
        expect(shared).toBeLessThanOrEqual(lcs(tokens(before), tokens(after)));
      }),
    );
  });

  it("lists added, changed, and removed blocks in the later order", () => {
    const before = doc();
    const after: PageDoc = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { id: "h1", level: 1 },
          content: [{ type: "text", text: "Risk review" }],
        },
        { type: "paragraph", attrs: { id: "new" }, content: [{ type: "text", text: "Added" }] },
      ],
    };
    const changes = pageChanges(before, after);
    expect(changes.map((c) => [c.block_id, c.change])).toEqual([
      ["h1", "changed"],
      ["p1", "removed"],
      ["p2", "removed"],
      ["p3", "removed"],
      ["p4", "removed"],
      ["p5", "removed"],
      ["p6", "removed"],
      ["new", "added"],
    ]);
  });
});

describe("the content schema", () => {
  it("takes the page as TipTap writes it", () => {
    expect(PageDocument.safeParse(doc()).success).toBe(true);
  });

  it("refuses a node or an attribute OfRecord does not know", () => {
    expect(
      PageDocument.safeParse({ type: "doc", content: [{ type: "image", attrs: { id: "x" } }] })
        .success,
    ).toBe(false);
    expect(
      PageDocument.safeParse({
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: "x", style: "red" } }],
      }).success,
    ).toBe(false);
    expect(
      PageDocument.safeParse({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "x" },
            content: [
              {
                type: "text",
                text: "a",
                marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

// One block id rule (schemas A-8): a cite link names a block the page schema would hold.
describe("a block's id", () => {
  it.each(["p1", "a".repeat(64), "A_b-9"])("%s is one in a page and in a cite link", (id) => {
    expect(blockId.safeParse(id).success).toBe(true);
    expect(parseCiteLink(`cite:page_block/${POLICY}/${id}`)?.target_block_id).toBe(id);
  });
  it.each(["", "a".repeat(65), "a.b", "a b"])("%j is none in either", (id) => {
    expect(blockId.safeParse(id).success).toBe(false);
    expect(parseCiteLink(`cite:page_block/${POLICY}/${id}`)?.target_block_id ?? null).toBeNull();
  });
});

// One rule for where a link may go (schemas B-8): the page schema and the comment reader agree.
describe("an allowed link", () => {
  const linked = (href: string) =>
    PageDocument.safeParse({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "x" },
          content: [{ type: "text", text: "a", marks: [{ type: "link", attrs: { href } }] }],
        },
      ],
    }).success;
  it.each([
    ["https://example.com", true],
    ["HTTP://example.com", true],
    ["mailto:ada@example.com", true],
    ["javascript:alert(1)", false],
    ["data:text/html,x", false],
    ["vbscript:x", false],
    ["ftp://example.com", false],
  ])("%s: %s, in a page and a comment alike", (href, allowed) => {
    expect(isAllowedLink(href)).toBe(allowed);
    expect(linked(href)).toBe(allowed);
    expect(commentMarkdown.validateLink(href)).toBe(allowed);
  });
});

describe("unlinked mentions", () => {
  const names = [
    { name: "Acme", key: "acme" },
    { name: "Acme Holdings", key: "holdings" },
    { name: "Case 12", key: "c12" },
  ];

  it("finds whole names, any case, the longer first, outside what is linked", () => {
    const text = "acme holdings asked; ACME agreed. Acmeville is not. See case 12 and Case 123.";
    expect(findMentions(text, names)).toEqual([
      { start: 0, end: 13, key: "holdings" },
      { start: 21, end: 25, key: "acme" },
      { start: 56, end: 63, key: "c12" },
    ]);
    expect(findMentions(text, names, [{ start: 0, end: 13 }])).toEqual([
      { start: 21, end: 25, key: "acme" },
      { start: 56, end: 63, key: "c12" },
    ]);
  });

  it("never overlaps, always matches its name but for case, and stays outside linked spans (property)", () => {
    const word = fc.constantFrom("Acme", "acme", "Holdings", "Case", "12", "x", "Policy", "Acmes");
    const run = fc.check(
      fc.property(
        fc.array(word, { maxLength: 12 }).map((w) => w.join(" ")),
        fc.array(fc.tuple(fc.nat(60), fc.nat(10)), { maxLength: 2 }),
        (text, spans) => {
          const linked = spans.map(([s, n]) => ({ start: s, end: s + n }));
          const found = findMentions(text, [...names, { name: "Policy", key: "p" }], linked);
          const byKey = new Map(
            [...names, { name: "Policy", key: "p" }].map((n) => [n.key, n.name]),
          );
          return found.every(
            (m, i) =>
              (i === 0 || (found[i - 1]?.end ?? 0) <= m.start) &&
              text.slice(m.start, m.end).toLowerCase() === byKey.get(m.key)?.toLowerCase() &&
              linked.every((l) => m.end <= l.start || m.start >= l.end),
          );
        },
      ),
      { numRuns: 2_000 },
    );
    expect(run.failed, fc.defaultReportMessage(run) ?? "").toBe(false);
  });
});
