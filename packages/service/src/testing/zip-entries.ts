import { crc32, inflateRawSync } from "node:zlib";

/** One entry of a ZIP as its central directory records it, with its data read back. */
export interface ListedEntry {
  path: string;
  method: number;
  flags: number;
  data: Uint8Array;
}

/**
 * Every entry of a ZIP, in the order written, read through its central directory, which also
 * holds a streamed entry's CRC and sizes (data descriptors, runtime audit R2-6). Each entry's CRC is
 * checked as `readZipEntry` checks it.
 */
export function zipEntries(zip: Uint8Array): ListedEntry[] {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = buf.byteLength - 22;
  if (end < 0 || buf.readUInt32LE(end) !== 0x06054b50) throw new Error("No end record.");
  const count = buf.readUInt16LE(end + 10);
  const entries: ListedEntry[] = [];
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("No central record.");
    const nameLength = buf.readUInt16LE(at + 28);
    const path = buf.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const data = readZipEntry(zip, path);
    if (!data) throw new Error(`${path} could not be read.`);
    entries.push({
      path,
      method: buf.readUInt16LE(at + 10),
      flags: buf.readUInt16LE(at + 8),
      data,
    });
    at += 46 + nameLength;
  }
  return entries;
}

/**
 * One entry of a ZIP, by its path, read back from the central directory, which also holds a
 * streamed entry's CRC and sizes; null when it holds no such entry. Checks the CRC.
 */
export function readZipEntry(zip: Uint8Array, path: string): Uint8Array | null {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = buf.byteLength - 22;
  if (end < 0 || buf.readUInt32LE(end) !== 0x06054b50) return null;
  const count = buf.readUInt16LE(end + 10);
  const wanted = Buffer.from(path, "utf8");
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLength = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 46, at + 46 + nameLength);
    if (name.equals(wanted)) return entryAt(buf, at);
    at += 46 + nameLength;
  }
  return null;
}

/** The data of the entry whose central record starts at `at`, inflated and its CRC checked. */
function entryAt(buf: Buffer, at: number): Uint8Array {
  const method = buf.readUInt16LE(at + 10);
  const crc = buf.readUInt32LE(at + 16);
  const compressed = buf.readUInt32LE(at + 20);
  const local = buf.readUInt32LE(at + 42);
  if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("The ZIP does not parse.");
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const body = buf.subarray(start, start + compressed);
  const data = method === 8 ? inflateRawSync(body) : body;
  if (crc32(data) !== crc) throw new Error("The ZIP entry does not match its CRC.");
  return new Uint8Array(data);
}
