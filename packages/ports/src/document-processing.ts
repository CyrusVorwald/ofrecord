/**
 * Derives Renditions from a Version's bytes (docs/documents.md, Processing). Phase 1 extracts text:
 * text formats as they are and PDF through a parser; anything else answers unsupported, and the
 * Version is ready with no text. The input is hostile: a malformed, encrypted, oversized, or slow
 * file answers unsupported rather than throwing, so a bad file never retries. The adapter throws
 * `PortError("provider_error")` only for a failure worth trying again, such as a remote service
 * that did not answer.
 */

/** The most text one Version keeps; longer text is cut here. */
export const EXTRACTED_TEXT_MAX_CHARS = 1_000_000;

export type ExtractedText = { text: string } | { unsupported: true };

export interface DocumentProcessingPort {
  /**
   * The text of the bytes, with NUL characters removed, invalid UTF-8 replaced, and at most
   * `EXTRACTED_TEXT_MAX_CHARS` characters. `contentType` is matched without case or parameters.
   */
  extractText(input: {
    body: ReadableStream<Uint8Array>;
    contentType: string;
  }): Promise<ExtractedText>;
}

/** The media type without parameters, in lower case: `Text/Plain; charset=utf-8` is `text/plain`. */
export const mediaType = (contentType: string): string =>
  (contentType.split(";")[0] ?? "").trim().toLowerCase();

/** The types whose bytes are their text. */
export const isTextType = (contentType: string): boolean => {
  const type = mediaType(contentType);
  return (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type.endsWith("+json") ||
    type.endsWith("+xml")
  );
};

/** Text as it is kept: no NUL characters, which Postgres `text` refuses, and cut to the limit. */
export function cleanText(text: string): string {
  const max = EXTRACTED_TEXT_MAX_CHARS;
  const clean = text.replaceAll("\u0000", "");
  if (clean.length <= max) return clean;
  // Never end on half of a surrogate pair.
  const code = clean.charCodeAt(max - 1);
  return clean.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}
