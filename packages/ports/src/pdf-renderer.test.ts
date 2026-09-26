import { describe, expect, it } from "vitest";
import type { PdfRendererPort, PdfRenderOptions } from "./pdf-renderer.ts";
import { minimalPdf } from "./testing/pdf.ts";
import {
  fillPageNumbers,
  htmlText,
  pageSizes,
  pdfRendererContract,
  textPdf,
} from "./testing/pdf-renderer.ts";
import { pdfPageSizes, pdfTextOf } from "./testing/pdf-text.ts";

/** A renderer built on `textPdf`, so the contract runs without a browser. */
function fakeRenderer(linesPerPage = 40): PdfRendererPort {
  return {
    async render(html: string, options: PdfRenderOptions) {
      const body = htmlText(html);
      const chunks: string[][] = [];
      for (let i = 0; i < body.length; i += linesPerPage)
        chunks.push(body.slice(i, i + linesPerPage));
      if (chunks.length === 0) chunks.push([]);
      const pages = chunks.map((lines, i) => [
        ...htmlText(fillPageNumbers(options.headerHtml ?? "", i + 1, chunks.length)),
        ...lines,
        ...htmlText(fillPageNumbers(options.footerHtml ?? "", i + 1, chunks.length)),
      ]);
      return textPdf(pages, options.format);
    },
    async close() {},
  };
}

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

  it("replaces characters outside Latin-1 and refuses no pages", async () => {
    expect(await pdfTextOf(minimalPdf([["漢字 ok"]]))).toEqual(["?? ok"]);
    expect(() => minimalPdf([])).toThrow();
  });

  it("uses the A4 page size when asked", async () => {
    const [size] = await pdfPageSizes(textPdf([["A4"]], "A4"));
    expect(size?.width).toBeCloseTo(pageSizes.A4.width, 1);
    expect(size?.height).toBeCloseTo(pageSizes.A4.height, 1);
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
