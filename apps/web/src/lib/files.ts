import type { EvidenceItem } from "@ofrecord/schemas";
import { MAX_PDF_READ_BYTES } from "@ofrecord/schemas/limits";
import { queryOptions, useMutation } from "@tanstack/react-query";
import { ApiError, apiFetch } from "./api";
import { keys } from "./keys";

// An evidence item's file: whether it opens in the page, its signed link, its bytes, its text, and
// a download, which an audit package's file shares. The link is read for every use and never kept,
// since a link read earlier may have lapsed whatever the client's clock says. A version's bytes and
// text never change, so their reads are static: no invalidation reads them again, and a
// reconnecting event stream leaves them alone.

export type Openable = EvidenceItem & { document_version_id: string; document_name: string };

/** An item that opens in the page: a document the reader can see. */
export const canOpen = (item: EvidenceItem): item is Openable =>
  item.kind === "document" && item.document_name !== null && item.document_version_id !== null;

/** A PDF whose pages the page draws: one no larger than the server reads for its text. */
export const drawsPages = (item: EvidenceItem) =>
  item.content_type === "application/pdf" && (item.size_bytes ?? 0) <= MAX_PDF_READ_BYTES;

const failure = (status: number, code: "network" | "unreadable", message: string) =>
  new ApiError(status, { error: { code, message, request_id: null } });

/** A read that answers a signed link: a version's, or a ready audit package's. */
export type LinkRead = (signal?: AbortSignal) => Promise<{ download_url: string | null }>;

export const versionLink =
  (id: string): LinkRead =>
  (signal) =>
    apiFetch("get-document-version", { document_version_id: id }, signal ? { signal } : {});

/** The signed link, read now, if it is one the app may open: its own origin or https. */
async function freshLink(read: LinkRead, signal?: AbortSignal) {
  const { download_url } = await read(signal);
  const link = download_url === null ? null : new URL(download_url, window.location.href);
  if (link && (link.origin === window.location.origin || link.protocol === "https:"))
    return link.href;
  throw failure(0, "unreadable", "The download link is not one the app can open.");
}

/** A version's bytes, read as its document opens and dropped once it closes. */
export const fileOptions = (id: string) =>
  queryOptions({
    queryKey: keys.documentFile(id),
    queryFn: async ({ signal }) => {
      const link = await freshLink(versionLink(id), signal);
      const response = await fetch(link, { signal }).catch((error) => {
        if (signal.aborted) throw error;
        throw failure(0, "network", "The file could not be reached. Check your connection.");
      });
      if (!response.ok) throw failure(response.status, "unreadable", "The file could not be read.");
      return response.arrayBuffer();
    },
    staleTime: "static",
    gcTime: 0,
  });

export const textOptions = (id: string) =>
  queryOptions({
    queryKey: keys.textRendition(id),
    queryFn: async ({ signal }) =>
      (await apiFetch("get-rendition", { document_version_id: id, kind: "text" }, { signal }))
        .content ?? "",
    staleTime: "static",
  });

/** Saves a file through the signed link its read answers, read at each press. */
export function useDownload() {
  return useMutation({
    // Offline, the read fails at once and says so, rather than waiting to download unannounced.
    networkMode: "always",
    mutationFn: (read: LinkRead) => freshLink(read),
    onSuccess: (href) => {
      const link = document.createElement("a");
      link.href = href;
      link.download = "";
      link.click();
    },
  });
}
