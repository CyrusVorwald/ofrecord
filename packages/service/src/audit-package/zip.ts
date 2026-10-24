import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * A bounded ZIP writer for the Audit package (ADR 0007: in-house, following yazl's layout). Every
 * entry is a regular file written in the order given: a local file header with the CRC and sizes
 * known up front (no data descriptors), the data deflated at level 6 unless it is already compressed
 * or storing is no larger (`bodyOf`),
 * UTF-8 names flagged by bit 11, no extra fields, no comments. One timestamp, `modifiedAt` in UTC,
 * goes on every entry, so the same entries always give the same bytes. No ZIP64: more than 65,535
 * entries or an archive past 4 GiB is refused.
 */
export interface ZipEntry {
  path: string;
  data: Uint8Array;
  /** The bytes' media type where the caller knows it, which decides whether deflate is tried. */
  contentType?: string;
}

/**
 * Media types whose bytes are already compressed, stored without a try (runtime audit R4-3):
 * images, audio and video, archives, and the ZIP-based office formats. PDFs are not among them:
 * many still shrink by a quarter.
 */
const COMPRESSED_TYPES =
  /^(image\/(jpeg|png|webp|gif|heic|heif|avif)|audio\/|video\/|application\/(zip|gzip|x-gzip|zstd|x-7z-compressed|vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.|epub\+zip))/i;
/** The same by name, as Info-ZIP's `zip -n` stores files with these suffixes untried. */
const COMPRESSED_SUFFIXES =
  /\.(jpe?g|png|webp|gif|heic|heif|avif|mp3|m4a|aac|ogg|opus|mp4|m4v|mov|webm|zip|gz|tgz|zst|7z|docx|xlsx|pptx|odt|ods|odp|epub)$/i;
/** How much of an entry of unknown kind is deflated to judge it, and the saving that earns the rest. */
const TRIAL_BYTES = 64 * 1024;
const TRIAL_SAVING = 0.05;

/**
 * The entry's bytes as written: stored when its kind is known to be compressed, or when deflating
 * its first 64 KiB saves under 5 percent, which costs about 3 ms where deflating 16 MiB of a JPEG
 * scan to save nothing held the event loop a third of a second; else deflated at level 6, and still
 * stored if that is no smaller. A function of the bytes and the name alone, so the same entries
 * always give the same archive.
 */
function bodyOf(entry: ZipEntry): Uint8Array {
  const data = entry.data;
  if (data.byteLength === 0) return data;
  if (COMPRESSED_TYPES.test(entry.contentType ?? "") || COMPRESSED_SUFFIXES.test(entry.path))
    return data;
  if (data.byteLength > TRIAL_BYTES) {
    const trial = deflateRawSync(data.subarray(0, TRIAL_BYTES), { level: 6 });
    if (trial.byteLength > TRIAL_BYTES * (1 - TRIAL_SAVING)) return data;
  }
  const deflated = deflateRawSync(data, { level: 6 });
  return deflated.byteLength < data.byteLength ? deflated : data;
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

/** Refuses entries no ZIP without ZIP64 holds, before any work: too many, a bad or repeated path, or 4 GiB. */
function checkEntries(entries: readonly ZipEntry[]): void {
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
}

/** What a local header and its central directory record share, from `at`: version needed to name length. */
function writeShared(header: Buffer, at: number, p: Prepared, dos: { date: number; time: number }) {
  header.writeUInt16LE(VERSION_NEEDED, at);
  header.writeUInt16LE(UTF8_NAME, at + 2);
  header.writeUInt16LE(p.method, at + 4);
  header.writeUInt16LE(dos.time, at + 6);
  header.writeUInt16LE(dos.date, at + 8);
  header.writeUInt32LE(p.crc, at + 10);
  header.writeUInt32LE(p.body.byteLength, at + 14);
  header.writeUInt32LE(p.size, at + 18);
  header.writeUInt16LE(p.name.byteLength, at + 22);
}

export function writeZip(entries: readonly ZipEntry[], options: { modifiedAt: Date }): Uint8Array {
  checkEntries(entries);
  const dos = dosDateTime(options.modifiedAt);
  const prepared: Prepared[] = [];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const body = bodyOf(entry);
    const p: Prepared = {
      name: Buffer.from(entry.path, "utf8"),
      method: body === entry.data ? STORE : DEFLATE,
      crc: crc32(entry.data),
      size: entry.data.byteLength,
      body,
      offset,
    };
    const header = Buffer.alloc(LOCAL_HEADER_SIZE);
    header.writeUInt32LE(LOCAL_FILE_HEADER, 0);
    writeShared(header, 4, p, dos);
    // 28: extra field length, 0 as allocated.
    chunks.push(header, p.name, p.body);
    offset += header.byteLength + p.name.byteLength + p.body.byteLength;
    prepared.push(p);
  }

  const directoryStart = offset;
  for (const p of prepared) {
    const header = Buffer.alloc(CENTRAL_HEADER_SIZE);
    header.writeUInt32LE(CENTRAL_DIRECTORY_HEADER, 0);
    header.writeUInt16LE(VERSION_MADE_BY, 4);
    writeShared(header, 6, p, dos);
    // 30 to 36: extra field and comment lengths, disk number start, internal attributes; 0 as allocated.
    header.writeUInt32LE(FILE_ATTRIBUTES, 38);
    header.writeUInt32LE(p.offset, 42);
    chunks.push(header, p.name);
    offset += header.byteLength + p.name.byteLength;
  }

  const end = Buffer.alloc(END_SIZE);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  // 4 and 6: this disk and the disk with the central directory, 0 as allocated.
  end.writeUInt16LE(prepared.length, 8);
  end.writeUInt16LE(prepared.length, 10);
  end.writeUInt32LE(offset - directoryStart, 12);
  end.writeUInt32LE(directoryStart, 16);
  // 20: comment length, 0 as allocated.
  chunks.push(end);

  return Buffer.concat(chunks);
}

/**
 * One entry of a ZIP `writeZip` wrote, by its path, read back from the central directory: what a
 * package's renewal reads its PDF from (renewal.ts); null when it holds no such entry. Checks the
 * CRC, so a stored package that changed is never renewed.
 */
export function readZipEntry(zip: Uint8Array, path: string): Uint8Array | null {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = buf.byteLength - END_SIZE;
  if (end < 0 || buf.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY) return null;
  const count = buf.readUInt16LE(end + 10);
  const wanted = Buffer.from(path, "utf8");
  for (let i = 0, at = buf.readUInt32LE(end + 16); i < count; i++) {
    if (buf.readUInt32LE(at) !== CENTRAL_DIRECTORY_HEADER) return null;
    const nameLength = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 46, at + 46 + nameLength);
    if (name.equals(wanted)) return entryAt(buf, at);
    at += CENTRAL_HEADER_SIZE + nameLength;
  }
  return null;
}

/** The data of the entry whose central record starts at `at`, inflated and its CRC checked. */
function entryAt(buf: Buffer, at: number): Uint8Array {
  const method = buf.readUInt16LE(at + 10);
  const crc = buf.readUInt32LE(at + 16);
  const compressed = buf.readUInt32LE(at + 20);
  const local = buf.readUInt32LE(at + 42);
  if (buf.readUInt32LE(local) !== LOCAL_FILE_HEADER) throw new Error("The ZIP does not parse.");
  const start =
    local + LOCAL_HEADER_SIZE + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const body = buf.subarray(start, start + compressed);
  const data = method === DEFLATE ? inflateRawSync(body) : body;
  if (crc32(data) !== crc) throw new Error("The ZIP entry does not match its CRC.");
  return new Uint8Array(data);
}
