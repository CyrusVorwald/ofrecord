import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import type { PdfRendererPort, PdfRenderOptions } from "../pdf-renderer.ts";
import { minimalPdf, pageSizes } from "./pdf.ts";
import { pdfPageSizes, pdfTextOf } from "./pdf-text.ts";

/** A text-only PDF of the given pages at the given page size, for fakes. */
export const textPdf = (pages: string[][], format: PdfRenderOptions["format"]): Uint8Array =>
  minimalPdf(pages, pageSizes[format]);

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entities[name.toLowerCase()] ?? whole;
  });

const blocks =
  "address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|thead|tfoot|tr|ul|caption";

/**
 * The visible text of an HTML document as lines, the way a fake renderer lays it out: no head, script,
 * style, or comments; a line per block element; cells separated by a space; entities decoded.
 */
export function htmlText(html: string): string[] {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|script|style|title|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(new RegExp(`<\\/?(?:${blocks})\\b[^>]*>`, "gi"), "\n")
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return decode(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
}

/** Fills elements with the classes `pageNumber` and `totalPages`, as a header or footer template does. */
export function fillPageNumbers(html: string, page: number, total: number): string {
  return html.replace(
    /<(\w+)([^>]*\bclass="([^"]*)"[^>]*)>[\s\S]*?<\/\1>/g,
    (whole, _tag: string, _attrs: string, classes: string) => {
      const list = classes.split(/\s+/);
      if (list.includes("pageNumber")) return String(page);
      if (list.includes("totalPages")) return String(total);
      return whole;
    },
  );
}

/** A line broken at spaces into lines of at most `width` characters, as a page would wrap it. */
function wrap(line: string, width: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current && current.length + 1 + word.length > width) {
      out.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) out.push(current);
  return out;
}

/**
 * The PDF a fake renderer makes of `html` without a browser: its visible text, wrapped at
 * `wrapWidth` characters when given, laid out `linesPerPage` lines to a page, each page with its
 * header and footer filled in. The same HTML always gives the same bytes. The service's
 * `staticPdfRenderer` lays out the same way and can call this.
 */
export function layoutTextPdf(
  html: string,
  options: PdfRenderOptions,
  layout: { linesPerPage: number; wrapWidth?: number },
): Uint8Array {
  const { linesPerPage, wrapWidth } = layout;
  const body = htmlText(html).flatMap((line) =>
    wrapWidth === undefined ? [line] : wrap(line, wrapWidth),
  );
  const chunks: string[][] = [];
  for (let i = 0; i < body.length; i += linesPerPage) chunks.push(body.slice(i, i + linesPerPage));
  if (chunks.length === 0) chunks.push([]);
  const pages = chunks.map((lines, i) => [
    ...htmlText(fillPageNumbers(options.headerHtml ?? "", i + 1, chunks.length)),
    ...lines,
    ...htmlText(fillPageNumbers(options.footerHtml ?? "", i + 1, chunks.length)),
  ]);
  return textPdf(pages, options.format);
}

const footer =
  '<div style="font-size:9px;width:100%;text-align:center">Package footer. Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>';
const header = '<div style="font-size:9px;width:100%;text-align:center">Case 42 header</div>';
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
const within = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected), `${actual} is near ${expected}`).toBeLessThan(2);

const page = (body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Contract</title></head><body>${body}</body></html>`;

const TIMEOUT = 60_000;

/**
 * Behaviour every PDF renderer must show. `make` returns a fresh renderer; each case closes it.
 * Pages carry their header and footer; nothing in the page runs or reaches the network.
 */
export function pdfRendererContract(
  name: string,
  make: () => PdfRendererPort | Promise<PdfRendererPort>,
) {
  describe(`${name} PDF renderer contract`, () => {
    async function using<T>(fn: (renderer: PdfRendererPort) => Promise<T>): Promise<T> {
      const renderer = await make();
      try {
        return await fn(renderer);
      } finally {
        await renderer.close();
      }
    }

    it(
      "renders a PDF with the body, header, and footer in the text layer",
      () =>
        using(async (renderer) => {
          const bytes = await renderer.render(
            page("<h1>Audit package</h1><p>Body text &amp; more.</p>"),
            { format: "Letter", headerHtml: header, footerHtml: footer },
          );
          expect(String.fromCharCode(...bytes.subarray(0, 5))).toBe("%PDF-");
          const [first] = await pdfTextOf(bytes);
          const text = flat(first ?? "");
          expect(text).toContain("Audit package");
          expect(text).toContain("Body text & more.");
          expect(text).toContain("Case 42 header");
          expect(text).toContain("Package footer. Page 1 of 1");
        }),
      TIMEOUT,
    );

    it(
      "uses the requested page size",
      () =>
        using(async (renderer) => {
          for (const format of ["A4", "Letter"] as const) {
            const sizes = await pdfPageSizes(
              await renderer.render(page("<p>Size</p>"), { format }),
            );
            expect(sizes.length).toBe(1);
            within(sizes[0]?.width ?? 0, pageSizes[format].width);
            within(sizes[0]?.height ?? 0, pageSizes[format].height);
          }
        }),
      TIMEOUT,
    );

    it(
      "paginates long content and numbers every page",
      () =>
        using(async (renderer) => {
          const lines = Array.from({ length: 200 }, (_, i) => `<p>Line ${i + 1}</p>`).join("");
          const bytes = await renderer.render(page(lines), {
            format: "A4",
            headerHtml: header,
            footerHtml: footer,
          });
          const pages = (await pdfTextOf(bytes)).map(flat);
          expect(pages.length).toBeGreaterThan(1);
          pages.forEach((text, i) => {
            expect(text).toContain("Case 42 header");
            expect(text).toContain(`Page ${i + 1} of ${pages.length}`);
          });
          expect(pages[0]).toMatch(/\bLine 1\b/);
          expect(pages[pages.length - 1]).toMatch(/\bLine 200\b/);
          const sizes = await pdfPageSizes(bytes);
          for (const size of sizes) within(size.width, pageSizes.A4.width);
        }),
      TIMEOUT,
    );

    it(
      "gives the same text layer for the same input",
      () =>
        using(async (renderer) => {
          const html = page("<h1>Same</h1><table><tr><td>a</td><td>b</td></tr></table>");
          const options = { format: "Letter", headerHtml: header, footerHtml: footer } as const;
          const first = await pdfTextOf(await renderer.render(html, options));
          const second = await pdfTextOf(await renderer.render(html, options));
          expect(second).toEqual(first);
        }),
      TIMEOUT,
    );

    it(
      "runs no script in the page",
      () =>
        using(async (renderer) => {
          const bytes = await renderer.render(
            page(
              '<p id="body">Original body</p><script>document.getElementById("body").textContent = "Script ran";</script>',
            ),
            { format: "Letter" },
          );
          const text = flat((await pdfTextOf(bytes)).join("\n"));
          expect(text).toContain("Original body");
          expect(text).not.toContain("Script ran");
        }),
      TIMEOUT,
    );

    it(
      "fetches nothing the page links to",
      async () => {
        let requests = 0;
        const server = createServer((_req, res) => {
          requests++;
          res.writeHead(200, { "content-type": "image/png" });
          res.end();
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
          await using(async (renderer) => {
            const bytes = await renderer.render(
              page(
                `<link rel="stylesheet" href="${origin}/style.css"><p>Linked</p><img src="${origin}/image.png" alt=""><div style="background:url(${origin}/background.png)">Styled</div>`,
              ),
              { format: "Letter" },
            );
            expect(flat((await pdfTextOf(bytes)).join("\n"))).toContain("Linked");
          });
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        expect(requests).toBe(0);
      },
      TIMEOUT,
    );

    it(
      "closes idempotently and renders again after a close",
      async () => {
        const renderer = await make();
        try {
          await renderer.render(page("<p>Before</p>"), { format: "Letter" });
          await renderer.close();
          await renderer.close();
          const bytes = await renderer.render(page("<p>After</p>"), { format: "Letter" });
          expect(flat((await pdfTextOf(bytes)).join("\n"))).toContain("After");
        } finally {
          await renderer.close();
        }
      },
      TIMEOUT,
    );
  });
}
