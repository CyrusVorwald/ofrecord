/**
 * Reads a PDF back for tests through the pdfjs-dist legacy build, which runs in Node. The worker
 * module is imported first so pdfjs parses on this thread; no fonts are loaded. pdfjs-dist 6 has no
 * `isEvalSupported` option: it removed the eval path entirely, so nothing in a PDF compiles to code.
 */
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfPageSize } from "./pdf.ts";

type Loaded = Awaited<ReturnType<typeof getDocument>["promise"]>;

async function withDocument<T>(bytes: Uint8Array, read: (doc: Loaded) => Promise<T>): Promise<T> {
  const task = getDocument({
    // pdfjs takes ownership of the buffer it is given, so it gets a copy.
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    return await read(doc);
  } finally {
    await task.destroy();
  }
}

/** The text layer of each page: items in reading order, a newline where pdfjs marks a line end. */
export function pdfTextOf(bytes: Uint8Array): Promise<string[]> {
  return withDocument(bytes, async (doc) => {
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str;
        if (item.hasEOL) text += "\n";
      }
      pages.push(text.replace(/[ \t]+\n/g, "\n").trim());
      page.cleanup();
    }
    return pages;
  });
}

/** Each page's size in points, from its view box. */
export function pdfPageSizes(bytes: Uint8Array): Promise<PdfPageSize[]> {
  return withDocument(bytes, async (doc) => {
    const sizes: PdfPageSize[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const [x0, y0, x1, y1] = page.view as [number, number, number, number];
      sizes.push({ width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) });
    }
    return sizes;
  });
}
