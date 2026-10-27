import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readZip } from "../testing/audit-scenario.ts";
import { readZipEntry, zipEntries } from "../testing/zip-entries.ts";
import {
  dosDateTime,
  FILE_ATTRIBUTES,
  leadingEntry,
  MAX_ENTRIES,
  validZipPath,
  writeZip,
  zipWriter,
} from "./zip.ts";

/**
 * Tests ported from yazl (test/test.js) and its byte layout (index.js): local file headers, the
 * central directory, the end record, DOS date and time, flags, CRC, and path validation.
 */
const modifiedAt = new Date("2026-05-03T14:05:07Z");
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));

const text = bytes(
  "The Audit package reproduces every history entry in order, with names beside ids.\n".repeat(40),
);
/** Bytes deflate cannot shrink, from a fixed xorshift32 sequence. */
const noise = (() => {
  const out = new Uint8Array(4096);
  let x = 0x9e3779b9;
  for (let i = 0; i < out.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
})();

describe("writeZip", () => {
  it("matches yazl byte for byte for two stored entries (golden vector)", () => {
    // yazl 3 addBuffer with { mtime, mode: 0o100644, compress: false, forceDosTimestamp: true } at TZ=UTC.
    const golden =
      "504b0304140000080000a370a35c20303a36060000000600000005000000612e74787468656c6c6f0a" +
      "504b0304140000080000a370a35cb781f0a508000000080000000a0000006469722fc3a92e74787472c3a973756dc3a9" +
      "504b01023f03140000080000a370a35c20303a360600000006000000050000000000000000000000a48100000000612e747874" +
      "504b01023f03140000080000a370a35cb781f0a508000000080000000a0000000000000000000000a481290000006469722fc3a92e747874" +
      "504b050600000000020002006b000000590000000000";
    const zip = writeZip(
      [
        { path: "a.txt", data: bytes("hello\n") },
        { path: "dir/é.txt", data: bytes("résumé") },
      ],
      { modifiedAt },
    );
    expect(Buffer.from(zip).toString("hex")).toBe(golden);
  });

  it("reads one entry from the front, stored or deflated, stops there, and refuses one whose bytes changed", async () => {
    // Quality B-3: a renewal reads the package's PDF without downloading the files after it.
    const pdf = new Uint8Array(Buffer.from("%PDF-1.7 ".repeat(200)));
    const tail = new Uint8Array(randomBytes(512 * 1024));
    const zip = writeZip(
      [
        { path: "a.txt", data: new Uint8Array([1]) },
        { path: "package.pdf", data: pdf },
        { path: "files/scan.bin", data: tail },
      ],
      { modifiedAt: new Date("2026-05-03T14:05:07Z") },
    );
    let pulled = 0;
    /** The ZIP in 4 KiB chunks, counting what is read. */
    const chunked = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled >= bytes.byteLength) return controller.close();
          const chunk = bytes.subarray(pulled, pulled + 4096);
          pulled += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
    expect(await leadingEntry(chunked(zip), "package.pdf")).toEqual(pdf);
    expect(pulled).toBeLessThan(16 * 1024);
    pulled = 0;
    expect(await leadingEntry(chunked(zip), "a.txt")).toEqual(new Uint8Array([1]));
    pulled = 0;
    expect(await leadingEntry(chunked(zip), "missing")).toBeNull();
    const tampered = new Uint8Array(zip);
    // A byte of the PDF's deflated data, which follows its local header and name.
    const inside = Buffer.from(zip).indexOf("package.pdf") + "package.pdf".length + 2;
    tampered[inside] = (tampered[inside] ?? 0) ^ 0xff;
    pulled = 0;
    await expect(leadingEntry(chunked(tampered), "package.pdf")).rejects.toThrow();
  });

  it("round trips names and contents, deflating only when it is smaller", () => {
    const entries = [
      { path: "manifest.json", data: bytes('{\n  "a": 1\n}\n') },
      { path: "package.json", data: text },
      { path: "csv/history.csv", data: bytes("\uFEFFsequence\r\n1\r\n") },
      { path: "unicōde/données.txt", data: bytes("unicode name") },
      { path: "empty.txt", data: new Uint8Array() },
      { path: "noise.bin", data: noise },
    ];
    const read = readZip(writeZip(entries, { modifiedAt }));
    expect(read.map((e) => e.path)).toEqual(entries.map((e) => e.path));
    read.forEach((e, i) => {
      expect(e.data).toEqual(entries[i]?.data);
    });
    const method = Object.fromEntries(read.map((e) => [e.path, e.method]));
    expect(method["package.json"]).toBe(8);
    expect(method["empty.txt"]).toBe(0);
    expect(method["noise.bin"]).toBe(0);
    const pkg = read.find((e) => e.path === "package.json");
    expect(pkg?.compressedSize).toBeLessThan(text.byteLength);
    const stored = read.find((e) => e.path === "noise.bin");
    expect(stored?.compressedSize).toBe(noise.byteLength);
  });

  it("writes the flags, versions, and attributes yazl writes, with no data descriptor", () => {
    for (const e of readZip(writeZip([{ path: "a.txt", data: text }], { modifiedAt }))) {
      expect(e.flags).toBe(1 << 11);
      expect(e.flags & (1 << 3)).toBe(0);
      expect(e.versionMadeBy).toBe(0x033f);
      expect(e.versionNeeded).toBe(20);
      expect(e.externalAttributes).toBe(FILE_ATTRIBUTES);
      expect(e.externalAttributes >>> 16).toBe(0o100644);
      expect(e.internalAttributes).toBe(0);
      expect(e.date).toBe(dosDateTime(modifiedAt).date);
      expect(e.time).toBe(dosDateTime(modifiedAt).time);
    }
  });

  it("is exactly as long as its headers, names, and data (yazl calculatedTotalSize)", () => {
    const entries = [
      { path: "a.txt", data: bytes("hello") },
      { path: "b/c.txt", data: noise },
    ];
    const zip = writeZip(entries, { modifiedAt });
    const read = readZip(zip);
    const expected =
      read.reduce((n, e) => n + 30 + 46 + 2 * Buffer.byteLength(e.path) + e.compressedSize, 0) + 22;
    expect(zip.byteLength).toBe(expected);
  });

  it("writes the same bytes for the same entries", () => {
    const entries = [
      { path: "manifest.json", data: text },
      { path: "csv/a.csv", data: noise },
    ];
    const first = writeZip(entries, { modifiedAt });
    const second = writeZip(entries, { modifiedAt: new Date(modifiedAt.getTime() + 999) });
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
  });

  it("writes an archive with no entries as a lone end record (yazl no entries)", () => {
    expect(Buffer.from(writeZip([], { modifiedAt })).toString("hex")).toBe(
      `504b0506${"00".repeat(18)}`,
    );
  });

  it("keeps entries in the order given (yazl entry order)", () => {
    const paths = ["z.txt", "a.txt", "m/b.txt", "m/a.txt"];
    const read = readZip(
      writeZip(
        paths.map((path) => ({ path, data: bytes(path) })),
        { modifiedAt },
      ),
    );
    expect(read.map((e) => e.path)).toEqual(paths);
  });

  it("refuses invalid and duplicate paths (yazl validateMetadataPath)", () => {
    for (const path of [
      "",
      "/abs.txt",
      "C:/x.txt",
      "c:x.txt",
      "a\\b.txt",
      "../up.txt",
      "a/../b.txt",
      "./a.txt",
      "a//b.txt",
      "dir/",
      "tab\there",
      "nul\u0000",
      "x".repeat(0x10000),
    ]) {
      expect(validZipPath(path), JSON.stringify(path.slice(0, 20))).toBe(false);
      expect(() => writeZip([{ path, data: bytes("x") }], { modifiedAt })).toThrow(RangeError);
    }
    for (const path of [
      "a.txt",
      "csv/history.csv",
      "résumé.pdf",
      "a..b/c",
      ".hidden",
      "x".repeat(0xffff),
    ]) {
      expect(validZipPath(path)).toBe(true);
    }
    expect(() =>
      writeZip(
        [
          { path: "a.txt", data: bytes("1") },
          { path: "a.txt", data: bytes("2") },
        ],
        { modifiedAt },
      ),
    ).toThrow("appears twice");
  });

  it("refuses more than 65,535 entries and an archive past 4 GiB instead of writing ZIP64", () => {
    const empty = new Uint8Array();
    const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({
      path: `f${i}`,
      data: empty,
    }));
    expect(() => writeZip(many, { modifiedAt })).toThrow("65535 entries");
    const huge = { byteLength: 0xffffffff } as Uint8Array;
    expect(() => writeZip([{ path: "big.bin", data: huge }], { modifiedAt })).toThrow("4 GiB");
    const half = { byteLength: 0x80000000 } as Uint8Array;
    expect(() =>
      writeZip(
        [
          { path: "a.bin", data: half },
          { path: "b.bin", data: half },
        ],
        { modifiedAt },
      ),
    ).toThrow("4 GiB");
  });

  it.skipIf(spawnSync("unzip", ["-v"]).status !== 0)("passes unzip -t", () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "ofrecord-zip-"));
    const file = join(dir.path, "package.zip");
    writeFileSync(
      file,
      writeZip(
        [
          { path: "manifest.json", data: text },
          { path: "csv/données.csv", data: bytes("a,b\r\n") },
          { path: "noise.bin", data: noise },
          { path: "empty.txt", data: new Uint8Array() },
        ],
        { modifiedAt },
      ),
    );
    const result = spawnSync("unzip", ["-tq", file], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/No errors detected/);
  });
});

describe("zipWriter (runtime R2-6)", () => {
  const modifiedAt = new Date("2026-10-24T12:00:00Z");
  /** `data` in pieces of at most 64 KiB, as storage reads it. */
  async function* chunks(data: Uint8Array) {
    for (let at = 0; at < data.byteLength; at += 65_536) yield data.subarray(at, at + 65_536);
  }
  const streamed = async (
    build: (zip: ReturnType<typeof zipWriter>) => Promise<void>,
  ): Promise<{ zip: Uint8Array; largest: number }> => {
    const out: Uint8Array[] = [];
    let largest = 0;
    const zip = zipWriter(
      async (chunk) => {
        largest = Math.max(largest, chunk.byteLength);
        out.push(chunk);
      },
      { modifiedAt },
    );
    await build(zip);
    await zip.finish();
    return { zip: Buffer.concat(out), largest };
  };
  const records = new TextEncoder().encode('{"id": 1}\n'.repeat(400_000));
  const stored = new Uint8Array(randomBytes(3 * 1024 * 1024));
  const known = {
    size: stored.byteLength,
    crc: crc32(stored),
    sha256: createHash("sha256").update(stored).digest("hex"),
  };

  it("writes bytes in hand, a known stored stream and a generated stream, never holding an entry whole", async () => {
    const { zip, largest } = await streamed(async (z) => {
      await z.add({ path: "a.json", data: bytes("{}") });
      await z.addDeflated("records.json", chunks(records));
      await z.addStored("packages/p.zip", known, chunks(stored));
    });
    expect(largest).toBeLessThanOrEqual(65_536);
    const read = zipEntries(zip);
    expect(read.map((e) => [e.path, e.method, e.flags & 8])).toEqual([
      ["a.json", 0, 0],
      ["records.json", 8, 8],
      ["packages/p.zip", 0, 0],
    ]);
    expect(Buffer.from(read[1]?.data ?? []).equals(Buffer.from(records))).toBe(true);
    expect(Buffer.from(readZipEntry(zip, "packages/p.zip") ?? []).equals(Buffer.from(stored))).toBe(
      true,
    );
  });

  it("gives the same bytes for the same entries", async () => {
    const once = () =>
      streamed((z) => z.addDeflated("records.json", chunks(records)).then(() => {}));
    expect(Buffer.from((await once()).zip).equals(Buffer.from((await once()).zip))).toBe(true);
  });

  it("refuses a stored stream whose bytes are not the ones known", async () => {
    const changed = new Uint8Array(stored);
    changed[10] = (changed[10] ?? 0) ^ 1;
    await expect(
      streamed(async (z) => {
        await z.addStored("packages/p.zip", known, chunks(changed));
      }),
    ).rejects.toThrow("changed while the archive was written");
  });

  it.skipIf(spawnSync("unzip", ["-v"]).status !== 0)("writes what unzip -t passes", async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "ofrecord-zip-"));
    const file = join(dir.path, "export.zip");
    const { zip } = await streamed(async (z) => {
      await z.addDeflated("records.json", chunks(records));
      await z.addStored("packages/p.zip", known, chunks(stored));
      await z.add({ path: "manifest.json", data: bytes("{}") });
    });
    writeFileSync(file, zip);
    const result = spawnSync("unzip", ["-tq", file], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/No errors detected/);
  });
});

describe("dosDateTime", () => {
  // Away from UTC, so a local-time getter in place of a UTC one fails these.
  const tz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "America/Los_Angeles";
  });
  afterAll(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it("packs the UTC calendar fields, flooring seconds to even", () => {
    expect(dosDateTime(new Date("2026-05-03T14:05:07Z"))).toEqual({
      date: (46 << 9) | (5 << 5) | 3,
      time: (14 << 11) | (5 << 5) | 3,
    });
    expect(dosDateTime(new Date("2026-12-31T23:59:59Z"))).toEqual({
      date: (46 << 9) | (12 << 5) | 31,
      time: (23 << 11) | (59 << 5) | 29,
    });
  });

  it("clamps to the DOS range (yazl timestamp encodings)", () => {
    expect(dosDateTime(new Date(0))).toEqual({ date: (0 << 9) | (1 << 5) | 1, time: 0 });
    expect(dosDateTime(new Date("2200-01-01T00:00:00Z"))).toEqual({
      date: (127 << 9) | (12 << 5) | 31,
      time: (23 << 11) | (59 << 5) | 29,
    });
    expect(() => dosDateTime(new Date(Number.NaN))).toThrow();
  });
});
