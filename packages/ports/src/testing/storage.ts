import { describe, expect, it } from "vitest";
import { isPortError } from "../errors.ts";
import type { SignedUpload, StoragePort } from "../storage.ts";
import { collect, streamOf, utf8 } from "./bytes.ts";
import type { FakeClock } from "./clock.ts";

/**
 * A fresh, empty store, the clock it reads, and `fetch`, which sends a request to a URL the store
 * signed, an upload or a download, as a browser would.
 */
export interface StorageFixture {
  storage: StoragePort;
  clock: FakeClock;
  fetch(request: Request): Promise<Response>;
}

/** What the store holds under `key`, as text, or null. */
async function stored(storage: StoragePort, key: string): Promise<string | null> {
  const body = await storage.read(key);
  return body && new TextDecoder().decode(await collect(body));
}

/** Behaviour every storage adapter must show. */
export function storageContract(name: string, make: () => Promise<StorageFixture>) {
  describe(`${name} storage contract`, () => {
    it("stores, reads, and deletes an object", async () => {
      const { storage } = await make();
      const key = "org/file-1";
      expect(await storage.read(key)).toBeNull();
      await storage.put(key, utf8("hello"), "text/plain");
      expect(await stored(storage, key)).toBe("hello");
      await storage.delete(key);
      expect(await storage.read(key)).toBeNull();
      await storage.delete(key);
    });

    it("accepts a streamed body and replaces an existing object", async () => {
      const { storage } = await make();
      const key = "org/file-2";
      await storage.put(key, utf8("first"), "text/plain");
      const payload = new Uint8Array(1000).map((_, i) => i % 251);
      await storage.put(key, streamOf(payload), "application/octet-stream");
      expect(await collect((await storage.read(key)) as ReadableStream<Uint8Array>)).toEqual(
        payload,
      );
    });

    it("refuses keys that are not of the minted shape", async () => {
      const { storage } = await make();
      for (const key of ["", "/abs", "a//b", "a/../b", "..", "a/.", "a b", "a\\b", "a/"]) {
        await expect(storage.put(key, utf8("x"), "text/plain")).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_key"),
        );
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

    it("refuses a content type that is not a media type as invalid input", async () => {
      const { storage } = await make();
      for (const contentType of ["", "text", "text/plain\n1"]) {
        await expect(storage.put("org/x", utf8("x"), contentType)).rejects.toSatisfy((e) =>
          isPortError(e, "invalid_input"),
        );
        await expect(
          storage.signedUploadUrl({ key: "org/x", contentType, maxSizeBytes: 5, ttlSeconds: 60 }),
        ).rejects.toSatisfy((e) => isPortError(e, "invalid_input"));
      }
    });

    it("signs an upload URL that parses and carries the expiry", async () => {
      const { storage, clock } = await make();
      const now = clock.now().getTime();
      const upload = await storage.signedUploadUrl({
        key: "org/file-3",
        contentType: "application/pdf",
        maxSizeBytes: 1024,
        ttlSeconds: 60,
      });
      expect(upload.method).toBe("PUT");
      expect(() => new URL(upload.url)).not.toThrow();
      expect(upload.headers["Content-Type"]).toBe("application/pdf");
      expect(upload.expiresAt.getTime()).toBeGreaterThanOrEqual(now + 60_000 - 1000);
      expect(upload.expiresAt.getTime()).toBeLessThanOrEqual(now + 60_000 + 1000);
    });

    it("signs a download that serves the object under the name asked, until it expires", async () => {
      const { storage, clock, fetch } = await make();
      await storage.put("org/file-3", utf8("pdf"), "application/pdf");
      const download = await storage.signedDownloadUrl({
        key: "org/file-3",
        ttlSeconds: 60,
        filename: "quote.pdf",
      });
      const got = await fetch(new Request(download));
      expect(got.status).toBe(200);
      expect(await got.text()).toBe("pdf");
      expect(got.headers.get("content-disposition")).toContain('filename="quote.pdf"');
      // Signed for its object alone: the same URL moved to another object opens nothing.
      await storage.put("org/file-4", utf8("other"), "text/plain");
      expect((await fetch(new Request(download.replace("file-3", "file-4")))).ok).toBe(false);
      clock.advance(61_000);
      expect((await fetch(new Request(download))).ok).toBe(false);
    });

    it("takes one signed upload, of its content type and size, until it expires", async () => {
      const { storage, clock, fetch } = await make();
      const sign = (key: string) =>
        storage.signedUploadUrl({
          key,
          contentType: "text/plain",
          maxSizeBytes: 5,
          ttlSeconds: 60,
        });
      const sent = async (upload: SignedUpload, body: string, headers = upload.headers) =>
        (await fetch(new Request(upload.url, { method: upload.method, body, headers }))).ok;
      const upload = await sign("org/up-1");
      expect(await sent(upload, "x", { "Content-Type": "text/html" })).toBe(false);
      expect(await sent(upload, "too long")).toBe(false);
      expect(await storage.read("org/up-1")).toBeNull();
      expect(await sent(upload, "hello")).toBe(true);
      expect(await sent(upload, "again")).toBe(false);
      expect(await stored(storage, "org/up-1")).toBe("hello");
      const late = await sign("org/up-2");
      clock.advance(61_000);
      expect(await sent(late, "hello")).toBe(false);
      expect(await storage.read("org/up-2")).toBeNull();
    });
  });
}
