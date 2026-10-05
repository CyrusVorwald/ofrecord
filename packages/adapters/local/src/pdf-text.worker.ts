/**
 * Runs in its own thread with a heap limit, started by `document-processing.ts` for one PDF. It
 * posts `{ text }`, or `{ unsupported: true }` for a file it cannot read or one over the page
 * limit. pdfjs parses on this thread: its worker module is imported before the library. Fonts
 * are never loaded, nothing is rendered, and pdfjs 6 has no eval path, so nothing in a file runs
 * as code. The library warns about the canvas it does not need on import, so warnings are quiet
 * here.
 */
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

export interface PdfTextJob {
  data: Uint8Array;
  maxPages: number;
  maxChars: number;
}

export type PdfTextAnswer = { text: string } | { unsupported: true };

const job = workerData as PdfTextJob;
const packageDir = fileURLToPath(new URL("./", import.meta.resolve("pdfjs-dist/package.json")));
const post = (answer: PdfTextAnswer) => parentPort?.postMessage(answer);

/** Runs of spaces become one, every line is trimmed, and blank lines collapse. */
const tidy = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();

async function extract(): Promise<PdfTextAnswer> {
  console.warn = () => {};
  console.log = () => {};
  // The worker module ships no types; importing it only registers it.
  const workerModule: string = "pdfjs-dist/legacy/build/pdf.worker.mjs";
  await import(workerModule);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: job.data,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: `${packageDir}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${packageDir}standard_fonts/`,
    wasmUrl: `${packageDir}wasm/`,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > job.maxPages) return { unsupported: true };
    const pages: string[] = [];
    let length = 0;
    for (let n = 1; n <= doc.numPages && length < job.maxChars; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str;
        if (item.hasEOL) text += "\n";
      }
      page.cleanup();
      const tidied = tidy(text);
      pages.push(tidied);
      length += tidied.length + 2;
    }
    // A blank line between pages.
    return { text: pages.join("\n\n") };
  } finally {
    await task.destroy();
  }
}

extract().then(post, () => post({ unsupported: true }));
