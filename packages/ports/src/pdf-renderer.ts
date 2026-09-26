/**
 * Renders a self-contained HTML document to PDF (docs/audit-package.md, PDF sections). The HTML is the
 * layout artifact, so the renderer is swappable. An adapter runs no script in the page and fetches
 * nothing over the network: everything the page shows is inline.
 */
export interface PdfRenderOptions {
  /**
   * Repeated at the top of every page. Elements with the classes `pageNumber` and `totalPages` are
   * filled with the page number and the page count.
   */
  headerHtml?: string;
  /** Repeated at the bottom of every page, with the same page number classes as the header. */
  footerHtml?: string;
  format: "A4" | "Letter";
}

export interface PdfRendererPort {
  /** The PDF bytes. Refuses with `render_failed`, or `unavailable` when the renderer cannot start. */
  render(html: string, options: PdfRenderOptions): Promise<Uint8Array>;
  /** Releases what the renderer holds. Idempotent; a later `render` starts it again. */
  close(): Promise<void>;
}
