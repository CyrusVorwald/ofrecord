import { readZipEntry } from "../audit-package/zip.ts";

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
