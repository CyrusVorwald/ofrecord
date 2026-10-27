import { randomBytes } from "node:crypto";
import * as zlib from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readZipEntry } from "../testing/zip-entries.ts";
import { writeZip } from "./zip.ts";

vi.mock("node:zlib", async (original) => {
  const actual = await original<typeof import("node:zlib")>();
  const deflateRawSync = actual.deflateRawSync;
  return { ...actual, deflateRawSync: vi.fn(deflateRawSync) };
});

/**
 * Runtime audit R4-3: every entry was deflated whole before the writer saw that storing was no
 * larger, 0.3 s of the event loop per 16 MiB of scans for nothing. Here the calls are counted.
 */
const deflate = vi.mocked(zlib.deflateRawSync);
const modifiedAt = new Date("2026-10-24T12:00:00Z");
const sizesDeflated = () => deflate.mock.calls.map(([data]) => (data as Uint8Array).byteLength);

describe("which ZIP entries are deflated", () => {
  beforeEach(() => {
    deflate.mockClear();
  });

  it("stores bytes that do not compress after deflating only their first 64 KiB", () => {
    const data = new Uint8Array(randomBytes(16 * 1024 * 1024));
    const zip = writeZip([{ path: "scan.bin", data }], { modifiedAt });
    expect(sizesDeflated()).toEqual([64 * 1024]);
    expect(Buffer.from(readZipEntry(zip, "scan.bin") ?? []).equals(data)).toBe(true);
  });

  it("stores an image or an archive untried, by its type or its name", () => {
    const data = new Uint8Array(randomBytes(200 * 1024));
    writeZip(
      [
        { path: "files/a-photo.jpg", data },
        { path: "files/b-scan", data, contentType: "image/png" },
        { path: "packages/cases-1-100.zip", data },
      ],
      { modifiedAt },
    );
    expect(sizesDeflated()).toEqual([]);
  });

  it("deflates text and a PDF that compresses, as before", () => {
    const text = new TextEncoder().encode("A line of a quote that repeats.\n".repeat(10_000));
    const zip = writeZip([{ path: "files/q.pdf", data: text, contentType: "application/pdf" }], {
      modifiedAt,
    });
    expect(sizesDeflated()).toEqual([64 * 1024, text.byteLength]);
    expect(zip.byteLength).toBeLessThan(text.byteLength / 10);
  });
});
