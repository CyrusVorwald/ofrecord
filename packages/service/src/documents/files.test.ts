import { randomUUID } from "node:crypto";
import { PortError } from "@ofrecord/ports";
import { describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { memoryStorage } from "../testing/ports.ts";
import { fileKey, fileSizeText, fileText, putAndReadBack, readStoredFile } from "./files.ts";

describe("a file as the page names it", () => {
  it("says its kind from a closed list and its size in units of 1024", () => {
    expect(fileText("application/pdf", 245_760)).toBe("PDF, 240 KB");
    expect(fileText("text/plain; charset=utf-8", 24)).toBe("Text, 24 bytes");
    expect(fileText("application/x-unknown", 1)).toBe("File, 1 byte");
    expect(fileSizeText(2.44 * 1024 * 1024)).toBe("2.4 MB");
    expect(fileSizeText(32 * 1024 * 1024)).toBe("32 MB");
    expect(fileSizeText(1024 * 1024 - 1)).toBe("1 MB");
  });
});

/** A stream that offers `chunks` copies of a chunk and says when its reader cancels it. */
function chunked(chunks: number, chunk = new TextEncoder().encode("12345")) {
  const cancelled: unknown[] = [];
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ < chunks) controller.enqueue(chunk);
      else controller.close();
    },
    cancel(reason) {
      cancelled.push(reason);
    },
  });
  return { stream, cancelled };
}

const reading = {
  async extractText({ body }: { body: ReadableStream<Uint8Array> }) {
    return { text: await new Response(body).text() };
  },
};

describe("stored bytes read back", () => {
  const key = fileKey(randomUUID(), randomUUID());

  it("closes the stored file's stream when extraction fails", async () => {
    const stored = chunked(3);
    const failure = new PortError("provider_error", "The text service is away.");
    const ports = {
      storage: { ...memoryStorage({ now: () => new Date() }), read: async () => stored.stream },
      documentProcessing: {
        async extractText(): Promise<never> {
          throw failure;
        },
      },
    };
    await expect(readStoredFile(ports, key, "text/plain")).rejects.toBe(failure);
    expect(stored.cancelled).toHaveLength(1);
  });

  it("refuses a streamed file past the limit and keeps none of it", async () => {
    const storage = memoryStorage({ now: () => new Date() });
    const ports = { storage, documentProcessing: reading };
    await expect(
      putAndReadBack(ports, key, chunked(3).stream, "text/plain", false, 12),
    ).rejects.toSatisfy(
      (e: unknown) => isServiceError(e, "invalid") && e.details.too_large === true,
    );
    expect(storage.objects.size).toBe(0);
    const kept = await putAndReadBack(ports, key, chunked(2).stream, "text/plain", false, 12);
    expect(kept.size).toBe(10);
  });
});
