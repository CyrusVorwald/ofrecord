import type { HttpSurface } from "./http.ts";

/**
 * Object storage for Files. Keys are minted by the service as `<organization_id>/<file_id>` and must
 * match `storageKeyPattern`; the adapter refuses anything else with `invalid_key`.
 */
export const storageKeyPattern = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

export const isStorageKey = (key: string): boolean =>
  storageKeyPattern.test(key) && key.split("/").every((s) => s !== "." && s !== "..");

export interface StoredObject {
  sizeBytes: number;
  contentType: string;
}

export interface SignedUpload {
  url: string;
  method: "PUT";
  /** Headers the client must send exactly. */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface StoragePort {
  put(
    key: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    contentType: string,
  ): Promise<void>;
  head(key: string): Promise<StoredObject | null>;
  read(key: string): Promise<ReadableStream<Uint8Array> | null>;
  /** Absence is not an error. */
  delete(key: string): Promise<void>;
  /**
   * A URL a browser may `PUT` bytes to until it expires, with the given content type and up to
   * `maxSizeBytes`, while nothing is stored under the key. The service's confirm step reads the
   * object back and records its hash.
   */
  signedUploadUrl(input: {
    key: string;
    contentType: string;
    maxSizeBytes: number;
    ttlSeconds: number;
  }): Promise<SignedUpload>;
  /** A URL a browser may `GET` until it expires; `filename` sets the download name. */
  signedDownloadUrl(input: { key: string; ttlSeconds: number; filename?: string }): Promise<string>;
  /** Present when the adapter serves its signed URLs from this process. */
  http?: HttpSurface;
}
