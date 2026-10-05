import { describe, expect, it } from "vitest";
import type { PdfRendererPort } from "./pdf-renderer.ts";
import { minimalPdf, minimalPdfLines } from "./testing/pdf.ts";
import {
  fillPageNumbers,
  htmlText,
  layoutTextPdf,
  pdfRendererContract,
} from "./testing/pdf-renderer.ts";
import { pdfPageSizes, pdfTextOf } from "./testing/pdf-text.ts";

/** A renderer built on `layoutTextPdf`, so the contract runs without a browser. */
const fakeRenderer = (linesPerPage = 40): PdfRendererPort => ({
  render: async (html, options) => layoutTextPdf(html, options, { linesPerPage }),
  async close() {},
});

pdfRendererContract("text fake", () => fakeRenderer());

describe("minimalPdf", () => {
  it("writes the same bytes for the same pages", () => {
    const pages = [["One", "Two"], ["Three"]];
    expect(minimalPdf(pages)).toEqual(minimalPdf(pages));
  });

  it("points every cross-reference entry at its object", () => {
    const bytes = minimalPdf([["A (b) \\ c"], ["Second"]]);
    const text = Buffer.from(bytes).toString("latin1");
    const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const entries = text
      .slice(xref)
      .split("\n")
      .slice(3)
      .filter((l) => / n $/.test(l));
    expect(entries.length).toBe(7);
    entries.forEach((line, i) => {
      const offset = Number(line.slice(0, 10));
      expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
  });

  it("reads back each page's lines in order, escaped characters intact", async () => {
    const bytes = minimalPdf([["Hello (world)", "Back \\ slash, café"], ["Page two"]]);
    expect(await pdfTextOf(bytes)).toEqual(["Hello (world)\nBack \\ slash, café", "Page two"]);
    expect(await pdfPageSizes(bytes)).toEqual([
      { width: 612, height: 792 },
      { width: 612, height: 792 },
    ]);
  });

  it("reads back its own lines without a parser, and none of another PDF", () => {
    const pages = [["Hello (world)", "Back \\ slash"], ["Page two"]];
    expect(minimalPdfLines(minimalPdf(pages))).toEqual(pages.flat());
    expect(minimalPdfLines(new TextEncoder().encode("%PDF-1.7\n%%EOF\n"))).toEqual([]);
  });

  it("replaces characters outside Latin-1 and refuses no pages", async () => {
    expect(await pdfTextOf(minimalPdf([["漢字 ok"]]))).toEqual(["?? ok"]);
    expect(() => minimalPdf([])).toThrow();
  });
});

describe("layoutTextPdf", () => {
  it("wraps each line at spaces to the given width and keeps every word", () => {
    const html = "<p>alpha beta gamma delta</p><p>epsilonzeta</p>";
    const pdf = layoutTextPdf(html, { format: "Letter" }, { linesPerPage: 40, wrapWidth: 10 });
    expect(minimalPdfLines(pdf)).toEqual(["alpha beta", "gamma", "delta", "epsilonzeta"]);
  });
});

describe("htmlText", () => {
  it("keeps visible text, a line per block, and drops head, script, style, and comments", () => {
    const html = `<!doctype html><html><head><title>T</title><style>p{color:red}</style></head>
      <body><h1>Title &amp; more</h1><!-- hidden --><p>One <b>bold</b>&nbsp;word</p>
      <script>document.write("x")</script><table><tr><td>a</td><td>b</td></tr></table>
      <p>&#65;&#x42; &lt;tag&gt; &unknown;</p></body></html>`;
    expect(htmlText(html)).toEqual(["Title & more", "One bold word", "a b", "AB <tag> &unknown;"]);
  });

  it("fills page numbers in a header or footer template", () => {
    expect(
      htmlText(
        fillPageNumbers(
          '<div>Page <span class="pageNumber"></span> of <span class="x totalPages"></span> <span class="other">kept</span></div>',
          2,
          5,
        ),
      ),
    ).toEqual(["Page 2 of 5 kept"]);
  });
});
