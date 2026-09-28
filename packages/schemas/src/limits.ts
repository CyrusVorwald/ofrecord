/** Sizes a browser reads as plain data, with no zod, and the server enforces. */

/**
 * The largest PDF the product reads: the server extracts no text from a larger one, and the web app
 * draws none, since a reader's browser would hold it about three times over.
 */
export const MAX_PDF_READ_BYTES = 64 * 1024 * 1024;
