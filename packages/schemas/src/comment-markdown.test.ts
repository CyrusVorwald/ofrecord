import { describe, expect, it } from "vitest";
import {
  type CommentNode,
  commentCitations,
  commentMarkdown,
  commentPlainText,
  commentTree,
  mentionIds,
} from "./comment-markdown.ts";
import { mentionMarkdown } from "./comment-text.ts";
import { type CiteTarget, parseCiteLink, writeCitation } from "./page-text.ts";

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
    // ten times the markers take ten to twenty times as long when linear, and a hundred when
    // quadratic. The parser is warmed first so compilation is not counted against the short run,
    // then the sizes are timed in turn and the fastest of seven of each kept, so a pause on the
    // runner slows both or is discarded.
    const best = { short: Number.POSITIVE_INFINITY, long: Number.POSITIVE_INFINITY };
    const time = (markers: number) => {
      const started = performance.now();
      commentTree("*a".repeat(markers));
      return performance.now() - started;
    };
    time(50_000);
    for (let i = 0; i < 7; i++) {
      best.short = Math.min(best.short, time(5000));
      best.long = Math.min(best.long, time(50_000));
    }
    expect(best.long / best.short).toBeLessThan(40);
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

// A Comment's citations are the ones its reader draws (schemas B-3), so Cited by and the read check
// never disagree with the comment as shown.
describe("a comment's citations", () => {
  const POLICY = "0190a000-0000-7000-8000-0000000000c1";
  const cite = `[Policy](cite:policy_version/${POLICY})`;
  const drawn = (body: string) =>
    commentTree(body)
      .flatMap(function all(n): CommentNode[] {
        return typeof n === "string" || !("children" in n) ? [n] : [n, ...n.children.flatMap(all)];
      })
      .filter((n) => typeof n !== "string" && "citation" in n).length;
  it.each([
    [`See ${cite}.`, 1],
    [`\`${cite}\``, 0],
    [`    ${cite}`, 0],
    [`\\\\${cite}`, 1],
    [`\\${cite}`, 0],
    [`${cite} and ${cite}`, 2],
  ])("%j: %i, as drawn", (body, count) => {
    expect(drawn(body)).toBe(count);
    expect(commentCitations(body)).toHaveLength(count);
  });

  // Drawn as a citation but in a form the text form does not hold: no citation may be drawn
  // without its record and its read check, so these are none (the service refuses them).
  it.each([
    ["a label with a line break", `[two\nlines](cite:policy_version/${POLICY})`],
    ["a link with a title", `[a](cite:policy_version/${POLICY} "title")`],
    ["a link in angle brackets", `[a](<cite:policy_version/${POLICY}>)`],
    ["a label over 500 characters", `[${"a".repeat(501)}](cite:policy_version/${POLICY})`],
  ])("%s is drawn and not recorded, so it is none", (_, body) => {
    expect(drawn(body)).toBe(1);
    expect(commentCitations(body)).toBeNull();
    expect(commentCitations(`${cite} and ${body}`)).toBeNull();
  });

  it("records a citation whose label holds what looks like a link", () => {
    const body = `${writeCitation("see ](cite:x) here", parseCiteLink(`cite:policy_version/${POLICY}`) as CiteTarget)} and ${cite}`;
    expect(commentCitations(body)?.map((c) => c.label)).toEqual(["see ](cite:x) here", "Policy"]);
  });

  it("keeps each citation's place in the text", () => {
    const body = `\`${cite}\` then ${cite}`;
    const [found] = commentCitations(body) ?? [];
    expect(found && body.slice(found.start, found.end)).toBe(cite);
    expect(found?.label).toBe("Policy");
  });
});
