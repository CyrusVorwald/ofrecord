import { createHash } from "node:crypto";
import { once } from "node:events";
import { crc32, createDeflateRaw, deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * A bounded ZIP writer for the Audit package and the exports (ADR 0007: in-house, following yazl's
 * layout). Every entry is a regular file written in the order given. Bytes in hand and a stream
 * whose CRC and size are known before it is written carry them in their local header; a stream
 * deflated as it is made carries them after its data, in a data descriptor (general purpose bit 3),
 * as yazl writes a stream. Data is deflated at level 6 unless it is already compressed or a trial
 * says deflate saves too little (`bodyOf`, `deflateSaves`). UTF-8 names flagged by bit 11, no extra
 * fields, no comments. One timestamp, `modifiedAt` in UTC, goes on every entry, so the same entries
 * always give the same bytes. No ZIP64: more than 65,535 entries or an archive past 4 GiB is
 * refused (`ZipTooLarge`).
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
export const TRIAL_BYTES = 64 * 1024;
const TRIAL_SAVING = 0.05;

/** Whether an entry's kind is known to be compressed, so it is stored untried. */
export const storedUntried = (path: string, contentType: string | undefined): boolean =>
  COMPRESSED_TYPES.test(contentType ?? "") || COMPRESSED_SUFFIXES.test(path);

/**
 * Whether deflating `sample`, an entry's first 64 KiB or all of a shorter one, saves 5 percent or
 * more: about 3 ms, where deflating 16 MiB of a JPEG scan to save nothing held the event loop a
 * third of a second. A streamed entry is deflated when it does and stored when it does not.
 */
export function deflateSaves(sample: Uint8Array): boolean {
  if (sample.byteLength === 0) return false;
  const trial = deflateRawSync(sample, { level: 6 });
  return trial.byteLength <= sample.byteLength * (1 - TRIAL_SAVING);
}

/**
 * Bytes in hand as written: stored when their kind is known to be compressed, or when deflating
 * their first 64 KiB saves under 5 percent; else deflated at level 6, and still stored if that is
 * no smaller. A function of the bytes and the name alone, so the same entries always give the same
 * archive.
 */
function bodyOf(entry: ZipEntry): Uint8Array {
  const data = entry.data;
  if (data.byteLength === 0) return data;
  if (storedUntried(entry.path, entry.contentType)) return data;
  if (data.byteLength > TRIAL_BYTES && !deflateSaves(data.subarray(0, TRIAL_BYTES))) return data;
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
/** General purpose bit 3: the CRC and sizes follow the data, in a data descriptor. */
const DESCRIBED = 1 << 3;
const DATA_DESCRIPTOR = 0x08074b50;
const DESCRIPTOR_SIZE = 16;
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
  flags: number;
  crc: number;
  size: number;
  compressed: number;
  offset: number;
}

/** A path no ZIP without ZIP64 can hold, or one already written, refused before any work. */
function checkPath(path: string, seen: Set<string>): void {
  if (!validZipPath(path)) throw new RangeError(`${JSON.stringify(path)} is not a valid ZIP path.`);
  if (seen.has(path)) throw new RangeError(`${JSON.stringify(path)} appears twice.`);
  seen.add(path);
  if (seen.size > MAX_ENTRIES)
    throw new RangeError(`A ZIP without ZIP64 holds at most ${MAX_ENTRIES} entries.`);
}

/** An archive that would pass what a ZIP without ZIP64 holds: 4 GiB. */
export class ZipTooLarge extends RangeError {
  constructor() {
    super("A ZIP without ZIP64 must stay under 4 GiB.");
  }
}
/** The most bytes an archive without ZIP64 holds. */
export const MAX_ZIP_BYTES = MAX_32;

const tooLarge = () => new ZipTooLarge();

/** Refuses entries no ZIP without ZIP64 holds, before any work: too many, a bad or repeated path, or 4 GiB. */
function checkEntries(entries: readonly ZipEntry[]): void {
  const seen = new Set<string>();
  let bound = END_SIZE;
  for (const entry of entries) {
    checkPath(entry.path, seen);
    // Stored data is never larger than the input, so this bounds the archive before any work.
    const name = Buffer.byteLength(entry.path, "utf8");
    bound += LOCAL_HEADER_SIZE + CENTRAL_HEADER_SIZE + 2 * name + entry.data.byteLength;
    if (entry.data.byteLength >= MAX_32 || bound >= MAX_32) throw tooLarge();
  }
}

/** What a local header and its central directory record share, from `at`: version needed to name length. */
function writeShared(header: Buffer, at: number, p: Prepared, dos: { date: number; time: number }) {
  header.writeUInt16LE(VERSION_NEEDED, at);
  header.writeUInt16LE(p.flags, at + 2);
  header.writeUInt16LE(p.method, at + 4);
  header.writeUInt16LE(dos.time, at + 6);
  header.writeUInt16LE(dos.date, at + 8);
  header.writeUInt32LE(p.crc, at + 10);
  header.writeUInt32LE(p.compressed, at + 14);
  header.writeUInt32LE(p.size, at + 18);
  header.writeUInt16LE(p.name.byteLength, at + 22);
}

/** An entry's local header and name; a described entry's CRC and sizes are 0 there, as yazl writes them. */
function localHeader(p: Prepared, dos: { date: number; time: number }): Buffer {
  const header = Buffer.alloc(LOCAL_HEADER_SIZE);
  header.writeUInt32LE(LOCAL_FILE_HEADER, 0);
  const shown = p.flags & DESCRIBED ? { ...p, crc: 0, compressed: 0, size: 0 } : p;
  writeShared(header, 4, shown, dos);
  // 28: extra field length, 0 as allocated.
  return Buffer.concat([header, p.name]);
}

/** The data descriptor after a described entry's data: its CRC and sizes, once known. */
function dataDescriptor(p: Prepared): Buffer {
  const d = Buffer.alloc(DESCRIPTOR_SIZE);
  d.writeUInt32LE(DATA_DESCRIPTOR, 0);
  d.writeUInt32LE(p.crc, 4);
  d.writeUInt32LE(p.compressed, 8);
  d.writeUInt32LE(p.size, 12);
  return d;
}

/** The central directory of `prepared`, starting at `start`, and the end record. */
function directory(
  prepared: readonly Prepared[],
  start: number,
  dos: { date: number; time: number },
) {
  const chunks: Buffer[] = [];
  let size = 0;
  for (const p of prepared) {
    const header = Buffer.alloc(CENTRAL_HEADER_SIZE);
    header.writeUInt32LE(CENTRAL_DIRECTORY_HEADER, 0);
    header.writeUInt16LE(VERSION_MADE_BY, 4);
    writeShared(header, 6, p, dos);
    // 30 to 36: extra field and comment lengths, disk number start, internal attributes; 0 as allocated.
    header.writeUInt32LE(FILE_ATTRIBUTES, 38);
    header.writeUInt32LE(p.offset, 42);
    chunks.push(header, p.name);
    size += header.byteLength + p.name.byteLength;
  }
  const end = Buffer.alloc(END_SIZE);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  // 4 and 6: this disk and the disk with the central directory, 0 as allocated.
  end.writeUInt16LE(prepared.length, 8);
  end.writeUInt16LE(prepared.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(start, 16);
  // 20: comment length, 0 as allocated.
  chunks.push(end);
  if (start + size + END_SIZE >= MAX_32) throw tooLarge();
  return Buffer.concat(chunks);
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
      flags: UTF8_NAME,
      crc: crc32(entry.data),
      size: entry.data.byteLength,
      compressed: body.byteLength,
      offset,
    };
    const header = localHeader(p, dos);
    chunks.push(header, body);
    offset += header.byteLength + body.byteLength;
    prepared.push(p);
  }
  chunks.push(directory(prepared, offset, dos));
  return Buffer.concat(chunks);
}

/** What one entry written by `zipWriter` holds: its size and SHA-256 before compression. */
export interface Written {
  path: string;
  size: number;
  sha256: string;
}

/** Counts, CRCs and hashes each chunk of `source` as it passes. */
function measured(source: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  const seen = { size: 0, crc: 0 };
  async function* passing() {
    for await (const chunk of source) {
      seen.size += chunk.byteLength;
      if (seen.size >= MAX_32) throw tooLarge();
      seen.crc = crc32(chunk, seen.crc);
      hash.update(chunk);
      yield chunk;
    }
  }
  return { passing: passing(), seen, digest: () => hash.digest("hex") };
}

/**
 * The same ZIP layout as `writeZip`, written entry by entry to `write` as it is made, so an archive
 * of any size is never held whole (runtime audit R2-6). `write` may refuse a chunk, which ends the
 * archive; it is awaited, so a slow reader slows the writer. Bytes in hand take `writeZip`'s store
 * rule; a stored stream whose size, CRC and SHA-256 are known before it is written (a package ZIP
 * already stored) has them in its local header and is checked against them as it passes; a
 * generated stream is deflated as it is made, its CRC and sizes in a data descriptor after it, as
 * yazl writes a stream. The same entries in the same order give the same bytes.
 */
export function zipWriter(
  write: (chunk: Uint8Array) => Promise<void>,
  options: { modifiedAt: Date },
) {
  const dos = dosDateTime(options.modifiedAt);
  const seen = new Set<string>();
  const prepared: Prepared[] = [];
  let offset = 0;
  const emit = async (chunk: Uint8Array) => {
    offset += chunk.byteLength;
    if (offset >= MAX_32) throw tooLarge();
    await write(chunk);
  };
  const start = (path: string, method: number, flags: number) => {
    checkPath(path, seen);
    return {
      name: Buffer.from(path, "utf8"),
      method,
      flags: UTF8_NAME | flags,
      crc: 0,
      size: 0,
      compressed: 0,
      offset,
    };
  };
  return {
    /** Writes bytes in hand. */
    async add(entry: ZipEntry): Promise<Written> {
      checkEntries([entry]);
      const body = bodyOf(entry);
      const p: Prepared = {
        ...start(entry.path, body === entry.data ? STORE : DEFLATE, 0),
        crc: crc32(entry.data),
        size: entry.data.byteLength,
        compressed: body.byteLength,
      };
      await emit(localHeader(p, dos));
      if (body.byteLength) await emit(body);
      prepared.push(p);
      return {
        path: entry.path,
        size: entry.data.byteLength,
        sha256: createHash("sha256").update(entry.data).digest("hex"),
      };
    },
    /**
     * Stores a stream known before it is written by its size, CRC-32 and SHA-256, refusing it when
     * what passes is not those bytes.
     */
    async addStored(
      path: string,
      known: { size: number; crc: number; sha256: string },
      source: AsyncIterable<Uint8Array>,
    ): Promise<Written> {
      if (known.size >= MAX_32) throw tooLarge();
      const p: Prepared = {
        ...start(path, STORE, 0),
        crc: known.crc,
        size: known.size,
        compressed: known.size,
      };
      await emit(localHeader(p, dos));
      const read = measured(source);
      for await (const chunk of read.passing) await emit(chunk);
      const sha256 = read.digest();
      if (read.seen.size !== known.size || read.seen.crc !== known.crc || sha256 !== known.sha256)
        throw new Error(`The bytes of ${path} changed while the archive was written.`);
      prepared.push(p);
      return { path, size: known.size, sha256 };
    },
    /** Deflates a stream as it is made, its CRC and sizes after it in a data descriptor. */
    async addDeflated(path: string, source: AsyncIterable<Uint8Array>): Promise<Written> {
      const p = start(path, DEFLATE, DESCRIBED);
      await emit(localHeader(p, dos));
      const read = measured(source);
      const deflater = createDeflateRaw({ level: 6 });
      // An error ends both sides; the loops below are what report it.
      deflater.on("error", () => {});
      const feeding = (async () => {
        for await (const chunk of read.passing)
          if (!deflater.write(chunk)) await once(deflater, "drain");
        deflater.end();
      })().catch((error: unknown) => deflater.destroy(error as Error));
      try {
        for await (const chunk of deflater as AsyncIterable<Buffer>) {
          p.compressed += chunk.byteLength;
          await emit(chunk);
        }
      } catch (error) {
        deflater.destroy(error as Error);
        throw error;
      }
      await feeding;
      p.crc = read.seen.crc;
      p.size = read.seen.size;
      await emit(dataDescriptor(p));
      prepared.push(p);
      return { path, size: p.size, sha256: read.digest() };
    },
    /** Writes the central directory and the end record; nothing may be added after. */
    async finish(): Promise<void> {
      await write(directory(prepared, offset, dos));
    },
  };
}

/** The ZIP `zipWriter` writes, as its callers add to it. */
export type ZipWriter = ReturnType<typeof zipWriter>;

/** The size, CRC-32 and SHA-256 of a stream, read through: what `addStored` needs before it writes. */
export async function measure(
  source: AsyncIterable<Uint8Array>,
): Promise<{ size: number; crc: number; sha256: string }> {
  const read = measured(source);
  for await (const _ of read.passing);
  return { size: read.seen.size, crc: read.seen.crc, sha256: read.digest() };
}

/** Up to the first `limit` bytes of a stream, which is then cancelled. */
export async function leadingBytes(
  source: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Uint8Array> {
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

/**
 * One entry of a ZIP, by its path, read from the front through the local headers before it, the
 * stream cancelled once it is read: what a package's renewal reads its PDF from (renewal.ts), so
 * the files after the PDF are never downloaded (quality B-3). Every entry before `package.pdf` is
 * written in hand, its CRC and sizes in its local header; a described entry ends the search, as
 * only streamed files, after the PDF, are described. Null when no such entry comes first. Checks
 * the CRC, so a stored package that changed is never renewed.
 */
export async function leadingEntry(
  source: ReadableStream<Uint8Array>,
  path: string,
): Promise<Uint8Array | null> {
  const reader = source.getReader();
  const chunks: Buffer[] = [];
  let held = 0;
  /** The next `n` bytes, or null when the stream ends first. */
  const take = async (n: number): Promise<Buffer | null> => {
    while (held < n) {
      const { done, value } = await reader.read();
      if (done) return null;
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      held += value.byteLength;
    }
    const all = chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks);
    chunks.length = 0;
    if (all.byteLength > n) chunks.push(all.subarray(n));
    held -= n;
    return all.subarray(0, n);
  };
  const wanted = Buffer.from(path, "utf8");
  try {
    for (;;) {
      const header = await take(LOCAL_HEADER_SIZE);
      if (header?.readUInt32LE(0) !== LOCAL_FILE_HEADER) return null;
      const flags = header.readUInt16LE(6);
      const method = header.readUInt16LE(8);
      const crc = header.readUInt32LE(14);
      const compressed = header.readUInt32LE(18);
      const nameLength = header.readUInt16LE(26);
      const named = await take(nameLength + header.readUInt16LE(28));
      if (!named || flags & DESCRIBED) return null;
      const body = await take(compressed);
      if (!body) throw new Error("The ZIP does not parse.");
      if (!named.subarray(0, nameLength).equals(wanted)) continue;
      const data = method === DEFLATE ? inflateRawSync(body) : body;
      if (crc32(data) !== crc) throw new Error("The ZIP entry does not match its CRC.");
      return new Uint8Array(data);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
