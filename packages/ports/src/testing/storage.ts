import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import type { StoragePort } from "../storage.ts";
import { collect, streamOf, utf8 } from "./bytes.ts";

/** Behaviour every storage adapter must show. `make` returns a fresh, empty store. */
export function storageContract(name: string, make: () => Promise<StoragePort>) {
  describe(`${name} storage contract`, () => {
    it("stores, describes, reads, and deletes an object", async () => {
      const storage = await make();
      const key = "org/file-1";
      expect(await storage.head(key)).toBeNull();
      expect(await storage.read(key)).toBeNull();
      await storage.put(key, utf8("hello"), "text/plain");
      expect(await storage.head(key)).toEqual({ sizeBytes: 5, contentType: "text/plain" });
      const body = await storage.read(key);
      expect(body).not.toBeNull();
      expect(await collect(body as ReadableStream<Uint8Array>)).toEqual(utf8("hello"));
      await storage.delete(key);
      expect(await storage.head(key)).toBeNull();
      await storage.delete(key);
    });

    it("accepts a streamed body and replaces an existing object", async () => {
      const storage = await make();
      const key = "org/file-2";
      await storage.put(key, utf8("first"), "text/plain");
      const payload = new Uint8Array(1000).map((_, i) => i % 251);
      await storage.put(key, streamOf(payload), "application/octet-stream");
      expect(await storage.head(key)).toEqual({
        sizeBytes: 1000,
        contentType: "application/octet-stream",
      });
      expect(await collect((await storage.read(key)) as ReadableStream<Uint8Array>)).toEqual(
        payload,
      );
    });

    it("refuses keys that are not of the minted shape", async () => {
      const storage = await make();
      for (const key of ["", "/abs", "a//b", "a/../b", "..", "a/.", "a b", "a\\b", "a/"]) {
        await expect(storage.put(key, utf8("x"), "text/plain")).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_key"),
        );
        await expect(storage.head(key)).rejects.toSatisfy((e) => isPortError(e, "invalid_key"));
        await expect(storage.read(key)).rejects.toSatisfy((e) => isPortError(e, "invalid_key"));
        await expect(storage.delete(key)).rejects.toSatisfy((e) => isPortError(e, "invalid_key"));
        await expect(
          storage.signedUploadUrl({
            key,
            contentType: "text/plain",
            maxSizeBytes: 1,
            ttlSeconds: 60,
          }),
        ).rejects.toSatisfy((e) => isPortError(e, "invalid_key"));
        await expect(storage.signedDownloadUrl({ key, ttlSeconds: 60 })).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_key"),
        );
      }
    });

    it("signs upload and download URLs that parse and carry the expiry", async () => {
      const storage = await make();
      const before = Date.now();
      const upload = await storage.signedUploadUrl({
        key: "org/file-3",
        contentType: "application/pdf",
        maxSizeBytes: 1024,
        ttlSeconds: 60,
      });
      expect(upload.method).toBe("PUT");
      expect(() => new URL(upload.url)).not.toThrow();
      expect(upload.headers["Content-Type"]).toBe("application/pdf");
      expect(upload.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 60_000 - 1000);
      expect(upload.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60_000 + 1000);
      await storage.put("org/file-3", utf8("pdf"), "application/pdf");
      const download = await storage.signedDownloadUrl({
        key: "org/file-3",
        ttlSeconds: 60,
        filename: "quote.pdf",
      });
      expect(() => new URL(download)).not.toThrow();
    });
  });
}
