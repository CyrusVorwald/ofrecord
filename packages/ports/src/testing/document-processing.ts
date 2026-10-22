import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  type DocumentProcessingPort,
  EXTRACTED_TEXT_MAX_CHARS,
  type ExtractedText,
} from "../document-processing.ts";
import { streamOf, utf8 } from "./bytes.ts";
import { minimalPdf } from "./pdf.ts";

/**
 * A one-page PDF laid out as `minimalPdf` lays one out, encrypted with the standard security
 * handler, revision 2 (40-bit RC4), under the user password "secret", by a one-off script; it opens
 * only with that password.
 */
const encryptedPdf = new Uint8Array(readFileSync(new URL("./encrypted.pdf", import.meta.url)));

const textOf = (result: ExtractedText): string => {
  if (!("text" in result)) throw new Error("Expected text, got unsupported.");
  return result.text;
};

/** The limits an adapter that reads PDFs holds them to, for `limited`. */
export interface PdfLimits {
  /** A larger PDF answers unsupported without being parsed. */
  maxPdfBytes: number;
  /** A PDF that takes longer to read answers unsupported. */
  timeoutMs: number;
}

/**
 * Behaviour every document processing adapter must show. `make` returns a ready adapter.
 * `limited`, for an adapter that parses PDFs under limits, makes one under the limits given, so the
 * port's promise that an oversized or slow file answers unsupported rather than throwing is shown
 * (an adapter that reads in a service elsewhere gives its own).
 */
export function documentProcessingContract(
  name: string,
  make: () => Promise<DocumentProcessingPort>,
  limited?: (limits: PdfLimits) => Promise<DocumentProcessingPort>,
) {
  describe(`${name} document processing contract`, () => {
    it("answers a text file as it is, from a stream that splits multi-byte characters", async () => {
      const processing = await make();
      const text = "Grüße aus Köln. 日本語のテキスト. 😀 done.\nSecond line.";
      const result = await processing.extractText({
        body: streamOf(utf8(text), 1),
        contentType: "text/plain",
      });
      expect(textOf(result)).toBe(text);
    });

    it("reads the media type without case or parameters", async () => {
      const processing = await make();
      const result = await processing.extractText({
        body: streamOf(utf8("a,b\n1,2\n"), 3),
        contentType: "Text/CSV; charset=utf-8",
      });
      expect(textOf(result)).toBe("a,b\n1,2\n");
    });

    it("removes NUL characters and replaces invalid UTF-8", async () => {
      const processing = await make();
      const bytes = new Uint8Array([0x61, 0x00, 0x62, 0xff, 0x63, 0xc3]);
      const result = await processing.extractText({
        body: streamOf(bytes, 2),
        contentType: "text/plain",
      });
      expect(textOf(result)).toBe("ab�c�");
    });

    it("keeps at most the maximum number of characters, never half a surrogate pair", async () => {
      const processing = await make();
      const long = "x".repeat(EXTRACTED_TEXT_MAX_CHARS + 25);
      const result = await processing.extractText({
        body: streamOf(utf8(long), 65_536),
        contentType: "text/plain",
      });
      expect(textOf(result).length).toBe(EXTRACTED_TEXT_MAX_CHARS);
      const kept = "x".repeat(EXTRACTED_TEXT_MAX_CHARS - 1);
      const split = await processing.extractText({
        body: streamOf(utf8(`${kept}😀x`), 65_536),
        contentType: "text/plain",
      });
      expect(textOf(split)).toBe(kept);
    });

    it("answers JSON and XML as text", async () => {
      const processing = await make();
      for (const contentType of [
        "application/json",
        "application/vnd.api+json",
        "application/xml",
        "image/svg+xml",
      ]) {
        const body = `{"type": "${contentType}"} <a>&amp;</a>`;
        const result = await processing.extractText({ body: streamOf(utf8(body)), contentType });
        expect(textOf(result), contentType).toBe(body);
      }
    });

    it("extracts a PDF's lines in reading order, page by page", async () => {
      const processing = await make();
      const pdf = minimalPdf([["Quote for six laptops", "Total 7200 USD"], ["Valid for 30 days"]]);
      const text = textOf(
        await processing.extractText({ body: streamOf(pdf, 1024), contentType: "application/pdf" }),
      );
      const positions = ["Quote for six laptops", "Total 7200 USD", "Valid for 30 days"].map(
        (line) => text.indexOf(line),
      );
      expect(positions.every((p) => p >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    });

    it("answers unsupported for a PDF it cannot parse", async () => {
      const processing = await make();
      const broken = utf8(`%PDF-1.7\n${"garbage ".repeat(64)}\n%%EOF\n`);
      expect(
        await processing.extractText({
          body: streamOf(broken, 16),
          contentType: "application/pdf",
        }),
      ).toEqual({ unsupported: true });
    });

    it("answers unsupported for a PDF that needs a password", async () => {
      const processing = await make();
      expect(
        await processing.extractText({
          body: streamOf(encryptedPdf, 256),
          contentType: "application/pdf",
        }),
      ).toEqual({ unsupported: true });
    });

    if (limited) {
      const generous: PdfLimits = { maxPdfBytes: 64 * 1024 * 1024, timeoutMs: 30_000 };
      it("answers unsupported for a PDF past its byte limit, and reads one at the limit", async () => {
        const pdf = minimalPdf([["Exact"]]);
        const read = async (maxPdfBytes: number) =>
          (await limited({ ...generous, maxPdfBytes })).extractText({
            body: streamOf(pdf, 4096),
            contentType: "application/pdf",
          });
        expect(textOf(await read(pdf.byteLength))).toBe("Exact");
        expect(await read(pdf.byteLength - 1)).toEqual({ unsupported: true });
      });

      it("answers unsupported for a PDF that takes longer than its time", async () => {
        const processing = await limited({ ...generous, timeoutMs: 1 });
        const pdf = minimalPdf([["Slow"]]);
        expect(
          await processing.extractText({
            body: streamOf(pdf, 4096),
            contentType: "application/pdf",
          }),
        ).toEqual({ unsupported: true });
      });
    }

    it("answers unsupported, never a throw, for office and image bytes it cannot read", async () => {
      const processing = await make();
      const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      for (const [bytes, contentType] of [
        [docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        [png, "image/png"],
      ] as const) {
        expect(await processing.extractText({ body: streamOf(bytes), contentType })).toEqual({
          unsupported: true,
        });
      }
    });
  });
}
