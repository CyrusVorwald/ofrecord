import { describe, expect, it } from "vitest";
import { commentMarkdown, commentPlainText, commentTree, mentionIds } from "./comment-markdown.ts";
import { mentionMarkdown } from "./comment-text.ts";

const ADA = "0190a000-0000-7000-8000-0000000000a1";
const ROWAN = "0190a000-0000-7000-8000-0000000000a2";
const p = (...children: unknown[]) => ({ tag: "p", children });

describe("the comment markdown", () => {
  it("reads every construct it enables", () => {
    expect(commentTree("**bold** *it* ~~gone~~ `x < y`")).toEqual([
      p(
        { tag: "strong", children: ["bold"] },
        " ",
        { tag: "em", children: ["it"] },
        " ",
        { tag: "s", children: ["gone"] },
        " ",
        { tag: "code", children: ["x < y"] },
      ),
    ]);
    expect(commentTree("one\ntwo\\\nthree")).toEqual([
      p("one", { tag: "br", children: [] }, "two", { tag: "br", children: [] }, "three"),
    ]);
    expect(commentTree("- a\n- b\n\n3. c")).toEqual([
      {
        tag: "ul",
        children: [
          { tag: "li", children: ["a"] },
          { tag: "li", children: ["b"] },
        ],
      },
      { tag: "ol", start: 3, children: [{ tag: "li", children: ["c"] }] },
    ]);
    expect(commentTree("> quoted\n\n```\nconst a = 1;\n```\n\n    indented")).toEqual([
      { tag: "blockquote", children: [p("quoted")] },
      { tag: "pre", children: [{ tag: "code", children: ["const a = 1;\n"] }] },
      { tag: "pre", children: [{ tag: "code", children: ["indented\n"] }] },
    ]);
    expect(commentTree("[the quote](https://example.com/q) \\*not\\*")).toEqual([
      p({ tag: "a", href: "https://example.com/q", children: ["the quote"] }, " *not*"),
    ]);
  });

  it("leaves out what it does not enable: headings, rules, tables, images", () => {
    expect(commentTree("# Title")).toEqual([p("# Title")]);
    expect(commentTree("---")).toEqual([p("---")]);
    expect(commentTree("![chart](https://example.com/c.png)")).toEqual([
      p("!", { tag: "a", href: "https://example.com/c.png", children: ["chart"] }),
    ]);
  });

  it("prints raw HTML and entities as text", () => {
    expect(commentTree('<script>alert(1)</script> <b onclick="x">b</b> &amp;')).toEqual([
      p('<script>alert(1)</script> <b onclick="x">b</b> &amp;'),
    ]);
  });

  it("keeps a link only to http, https, mailto, or an Actor", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc"]) {
      expect(commentTree(`[x](${href})`)).toEqual([p(`[x](${href})`)]);
    }
    expect(commentMarkdown.validateLink("javascript:https://x")).toBe(false);
    expect(commentTree("[site](http://example.com)")).toEqual([
      p({ tag: "a", href: "http://example.com", children: ["site"] }),
    ]);
    expect(commentTree("[mail](mailto:ada@example.com)")).toEqual([
      p({ tag: "a", href: "mailto:ada@example.com", children: ["mail"] }),
    ]);
  });

  it("links a bare https address, and not a bare domain or email", () => {
    expect(commentTree("See https://example.com/quote.pdf.")).toEqual([
      p(
        "See ",
        {
          tag: "a",
          href: "https://example.com/quote.pdf",
          children: ["https://example.com/quote.pdf"],
        },
        ".",
      ),
    ]);
    expect(commentTree("example.com ada@example.com")).toEqual([p("example.com ada@example.com")]);
  });

  it("reads a mention as its Actor, and one inside code as code", () => {
    const body = `Thanks ${mentionMarkdown("Ada [Approver]", ADA)}, and \`${mentionMarkdown("Rowan", ROWAN)}\``;
    expect(commentTree(body)).toEqual([
      p("Thanks ", { mention: ADA }, ", and ", {
        tag: "code",
        children: [mentionMarkdown("Rowan", ROWAN)],
      }),
    ]);
    expect(mentionIds(`${body} ${mentionMarkdown("Ada", ADA)}`)).toEqual([ADA]);
    expect(mentionIds(`[not a uuid](actor:ada) ${mentionMarkdown("Rowan", ROWAN)}`)).toEqual([
      ROWAN,
    ]);
    expect(mentionIds(mentionMarkdown("Ada", ADA.toUpperCase()))).toEqual([ADA]);
  });

  it("makes a mention only with the @ before it", () => {
    expect(commentTree(`[Ada](actor:${ADA})`)).toEqual([
      p({ tag: "a", href: `actor:${ADA}`, children: ["Ada"] }),
    ]);
    expect(commentTree(`@[Ada](actor:${ADA})`)).toEqual([p({ mention: ADA })]);
    expect(commentTree(`Hi [Ada](actor:${ADA})`)).toEqual([
      p("Hi ", { tag: "a", href: `actor:${ADA}`, children: ["Ada"] }),
    ]);
    expect(commentTree("@[site](https://example.com)")).toEqual([
      p("@", { tag: "a", href: "https://example.com", children: ["site"] }),
    ]);
    // The editor takes a mention's label from its token, as typed.
    const [paragraph] = commentMarkdown
      .parse(mentionMarkdown("Ada [Approver]", ADA), {})
      .filter((t) => t.type === "inline");
    expect(paragraph?.children?.find((t) => t.type === "mention")?.content).toBe("Ada [Approver]");
    const [styled] = commentMarkdown
      .parse(`@[*Ada* Lee](actor:${ADA})`, {})
      .filter((t) => t.type === "inline");
    expect(styled?.children?.find((t) => t.type === "mention")?.content).toBe("Ada Lee");
  });

  it("reads a long run of markers in linear time", () => {
    // A wall-clock limit fails on a busy shared runner, so this compares the parser with itself:
    // eight times the markers take about eight times as long when the rule is linear, and
    // sixty-four times as long when it is quadratic. The sizes are timed in turn, the fastest of
    // several kept, so a stall on the runner slows both or is discarded; the limit of 24 sits
    // between the two growth rates with room for noise on either side.
    const small = "*a".repeat(4000);
    const large = "*a".repeat(32_000);
    const time = (body: string) => {
      const started = performance.now();
      commentTree(body);
      return performance.now() - started;
    };
    time(large); // warm the parser so compilation is not counted against the first size
    let fastestSmall = Number.POSITIVE_INFINITY;
    let fastestLarge = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 7; round += 1) {
      fastestSmall = Math.min(fastestSmall, time(small));
      fastestLarge = Math.min(fastestLarge, time(large));
    }
    expect(fastestLarge / fastestSmall).toBeLessThan(24);
  });

  it("reads as plain text, a line each, for a notice", () => {
    const names = (id: string) => (id === ADA ? "Ada Approver" : "Someone");
    const body = [
      `Hi ${mentionMarkdown("Ada Approver", ADA)}, see **the** [quote](https://example.com/q) and https://example.com/r`,
      "",
      "- one\n  - nested\n- two",
      "",
      "2. second\n3. third",
      "",
      "> quoted\nline",
      "",
      "```\nconst a = 1;\nconst b = 2;\n```",
    ].join("\n");
    expect(commentPlainText(body, names)).toEqual([
      "Hi @Ada Approver, see the quote (https://example.com/q) and https://example.com/r",
      "- one",
      "  - nested",
      "- two",
      "2. second",
      "3. third",
      "> quoted",
      "> line",
      "const a = 1;",
      "const b = 2;",
    ]);
  });
});
