import { crc32, deflateRawSync } from "node:zlib";

/**
 * A bounded ZIP writer for the Audit package (ADR 0007: in-house, following yazl's layout). Every
 * entry is a regular file written in the order given: a local file header with the CRC and sizes
 * known up front (no data descriptors), the data deflated at level 6 unless storing is no larger,
 * UTF-8 names flagged by bit 11, no extra fields, no comments. One timestamp, `modifiedAt` in UTC,
 * goes on every entry, so the same entries always give the same bytes. No ZIP64: more than 65,535
 * entries or an archive past 4 GiB is refused.
 */
export interface ZipEntry {
  path: string;
  data: Uint8Array;
}

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_SIZE = 22;
/** Made by Unix (3) with spec version 6.3, as yazl writes, so the external attributes read as a mode. */
const VERSION_MADE_BY = (3 << 8) | 63;
/** 2.0: deflate and UTF-8 names. */
const VERSION_NEEDED = 20;
const UTF8_NAME = 1 << 11;
const STORE = 0;
const DEFLATE = 8;
/** A regular file, rw-r--r--. */
export const FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;
export const MAX_ENTRIES = 0xffff;
const MAX_32 = 0xffffffff;

/**
 * A relative path with `/` separators: not empty, no leading or trailing slash, no empty, `.`, or
 * `..` segment, no backslash, drive letter, or control character, at most 65,535 UTF-8 bytes.
 */
export function validZipPath(path: string): boolean {
  if (path.length === 0 || Buffer.byteLength(path, "utf8") > 0xffff) return false;
  if (path.includes("\\") || /^[a-zA-Z]:/.test(path)) return false;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return path.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

const MIN_DOS = Date.UTC(1980, 0, 1);
const MAX_DOS = Date.UTC(2107, 11, 31, 23, 59, 58);

/** MS-DOS date and time fields from the UTC calendar, clamped to 1980 to 2107, seconds floored to even. */
export function dosDateTime(at: Date): { date: number; time: number } {
  const ms = at.getTime();
  if (Number.isNaN(ms)) throw new RangeError("The ZIP timestamp is not a valid date.");
  const d = new Date(Math.min(Math.max(ms, MIN_DOS), MAX_DOS));
  return {
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
  };
}

interface Prepared {
  name: Buffer;
  method: number;
  crc: number;
  size: number;
  body: Uint8Array;
  offset: number;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function writeZip(entries: readonly ZipEntry[], options: { modifiedAt: Date }): Uint8Array {
  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(`A ZIP without ZIP64 holds at most ${MAX_ENTRIES} entries.`);
  }
  const seen = new Set<string>();
  let bound = END_SIZE;
  for (const entry of entries) {
    if (!validZipPath(entry.path))
      throw new RangeError(`${JSON.stringify(entry.path)} is not a valid ZIP path.`);
    if (seen.has(entry.path)) throw new RangeError(`${JSON.stringify(entry.path)} appears twice.`);
    seen.add(entry.path);
    // Stored data is never larger than the input, so this bounds the archive before any work.
    const name = Buffer.byteLength(entry.path, "utf8");
    bound += LOCAL_HEADER_SIZE + CENTRAL_HEADER_SIZE + 2 * name + entry.data.byteLength;
    if (entry.data.byteLength >= MAX_32 || bound >= MAX_32) {
      throw new RangeError("A ZIP without ZIP64 must stay under 4 GiB.");
    }
  }

  const { date, time } = dosDateTime(options.modifiedAt);
  const prepared: Prepared[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const deflated = entry.data.byteLength > 0 ? deflateRawSync(entry.data, { level: 6 }) : null;
    const useDeflate = deflated !== null && deflated.byteLength < entry.data.byteLength;
    const p: Prepared = {
      name: Buffer.from(entry.path, "utf8"),
      method: useDeflate ? DEFLATE : STORE,
      crc: crc32(entry.data),
      size: entry.data.byteLength,
      body: useDeflate && deflated ? deflated : entry.data,
      offset,
    };
    const header = Buffer.alloc(LOCAL_HEADER_SIZE);
    header.writeUInt32LE(LOCAL_FILE_HEADER, 0);
    header.writeUInt16LE(VERSION_NEEDED, 4);
    header.writeUInt16LE(UTF8_NAME, 6);
    header.writeUInt16LE(p.method, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt32LE(p.crc, 14);
    header.writeUInt32LE(p.body.byteLength, 18);
    header.writeUInt32LE(p.size, 22);
    header.writeUInt16LE(p.name.byteLength, 26);
    header.writeUInt16LE(0, 28);
    chunks.push(header, p.name, p.body);
    offset += header.byteLength + p.name.byteLength + p.body.byteLength;
    prepared.push(p);
  }

  const directoryStart = offset;
  for (const p of prepared) {
    const header = Buffer.alloc(CENTRAL_HEADER_SIZE);
    header.writeUInt32LE(CENTRAL_DIRECTORY_HEADER, 0);
    header.writeUInt16LE(VERSION_MADE_BY, 4);
    header.writeUInt16LE(VERSION_NEEDED, 6);
    header.writeUInt16LE(UTF8_NAME, 8);
    header.writeUInt16LE(p.method, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(date, 14);
    header.writeUInt32LE(p.crc, 16);
    header.writeUInt32LE(p.body.byteLength, 20);
    header.writeUInt32LE(p.size, 24);
    header.writeUInt16LE(p.name.byteLength, 28);
    header.writeUInt16LE(0, 30); // extra field length
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number start
    header.writeUInt16LE(0, 36); // internal attributes
    header.writeUInt32LE(FILE_ATTRIBUTES, 38);
    header.writeUInt32LE(p.offset, 42);
    chunks.push(header, p.name);
    offset += header.byteLength + p.name.byteLength;
  }

  const end = Buffer.alloc(END_SIZE);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with the central directory
  end.writeUInt16LE(prepared.length, 8);
  end.writeUInt16LE(prepared.length, 10);
  end.writeUInt32LE(offset - directoryStart, 12);
  end.writeUInt32LE(directoryStart, 16);
  end.writeUInt16LE(0, 20); // comment length
  chunks.push(end);

  const out = new Uint8Array(offset + END_SIZE);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}
