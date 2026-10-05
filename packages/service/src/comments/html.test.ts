import { describe, expect, it } from "vitest";
import { commentHtml } from "./html.ts";

const ADA = "0190a000-0000-7000-8000-0000000000a1";
const names = (id: string) => (id === ADA ? "Ada <Approver>" : "Someone");

describe("a comment as HTML", () => {
  it("escapes every text and address at the leaf", () => {
    expect(commentHtml('<img src=x onerror="alert(1)"> & "quotes"', { names })).toBe(
      "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;quotes&quot;</p>",
    );
    expect(commentHtml('[x](https://example.com/?a="b"&c)', { names })).toBe(
      '<p><a href="https://example.com/?a=%22b%22&amp;c">x</a></p>',
    );
  });

  it("puts the page's classes on each element and leaves the rest bare", () => {
    expect(
      commentHtml("**b** and `c`\n\n1. one", {
        names,
        classes: { strong: "font-semibold", ol: "list-decimal pl-5" },
      }),
    ).toBe(
      '<p><strong class="font-semibold">b</strong> and <code>c</code></p><ol class="list-decimal pl-5"><li>one</li></ol>',
    );
    expect(commentHtml("```\nx\n```", { names, classes: { pre: "p-3", code: "px-1" } })).toBe(
      '<pre class="p-3"><code>x\n</code></pre>',
    );
  });

  it("names a mention as the Actor is named now", () => {
    expect(
      commentHtml(`Thanks @[Old name](actor:${ADA})`, {
        names,
        classes: { mention: "font-medium" },
      }),
    ).toBe('<p>Thanks <span class="font-medium">@Ada &lt;Approver&gt;</span></p>');
  });

  it("prints a link's address after its text on paper", () => {
    expect(
      commentHtml("[quote](https://example.com/q) https://example.com", { names, printed: true }),
    ).toBe("<p>quote (https://example.com/q) https://example.com</p>");
  });
});
