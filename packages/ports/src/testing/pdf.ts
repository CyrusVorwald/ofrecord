/**
 * A deterministic PDF 1.4 for tests: each page lists its lines top to bottom in Helvetica with
 * WinAnsiEncoding. Characters outside Latin-1 become "?". The same input always gives the same bytes.
 * `minimalPdfLines` reads the lines back without a parser.
 */
import type { PdfRenderOptions } from "../pdf-renderer.ts";

export interface PdfPageSize {
  width: number;
  height: number;
}

/** Page sizes in points: A4 is 210 by 297 mm, Letter 8.5 by 11 inches. */
export const pageSizes: Record<PdfRenderOptions["format"], PdfPageSize> = {
  A4: { width: 595.28, height: 841.89 },
  Letter: { width: 612, height: 792 },
};

export const LETTER: PdfPageSize = pageSizes.Letter;

const FONT_SIZE = 11;
const LEADING = 14;
const MARGIN = 54;

/** The characters a PDF literal string must escape, and Latin-1 only. */
function literal(line: string): string {
  let out = "";
  for (const ch of line) {
    const code = ch.codePointAt(0) as number;
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (code === 0x0a || code === 0x0d || code === 0x09) out += " ";
    else if (code < 0x20 || code > 0xff) out += "?";
    else out += ch;
  }
  return `(${out})`;
}

const points = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** A line shown as a literal string: `(text) Tj`, with `\\`, `(`, and `)` escaped. */
const SHOWN_LINE = /\(((?:\\.|[^\\)])*)\) Tj/g;

function contentStream(lines: string[], size: PdfPageSize): string {
  const top = size.height - MARGIN - FONT_SIZE;
  const body = lines.map((line, i) => `${i === 0 ? "" : "T* "}${literal(line)} Tj`).join("\n");
  return `BT\n/F1 ${FONT_SIZE} Tf\n${LEADING} TL\n${MARGIN} ${points(top)} Td\n${body}\nET\n`;
}

export function minimalPdf(pages: string[][], size: PdfPageSize = LETTER): Uint8Array {
  if (pages.length === 0) throw new Error("A PDF needs at least one page.");
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  pages.forEach((lines, i) => {
    const pageId = pageIds[i] as number;
    const stream = contentStream(lines, size);
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${points(size.width)} ${points(size.height)}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
    objects[pageId + 1] =
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`;
  });

  // The header's second line is binary so tools treat the file as binary (PDF 1.4, 3.4.1).
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

/** The lines `minimalPdf` wrote, pages in order, unescaped; none for a PDF it did not write. */
export function minimalPdfLines(bytes: Uint8Array): string[] {
  return [...Buffer.from(bytes).toString("latin1").matchAll(SHOWN_LINE)].map((m) =>
    (m[1] ?? "").replace(/\\(.)/g, "$1"),
  );
}
