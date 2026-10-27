import { byCodeUnit } from "@ofrecord/engine";
import type { StoragePort } from "@ofrecord/ports";
import type { AuditBundle } from "@ofrecord/schemas";
import { sha256Hex } from "../hash.ts";
import type { ZipEntry } from "./zip.ts";

/**
 * The bytes of the Document Versions cited as Evidence, in the package under `files/`
 * (docs/audit-package.md, Files; ADR 0017, Evidence bytes first): an auditor reads what each decider
 * read. Each distinct SHA-256 goes in once. Files are taken in the order the Evidence section lists
 * them, Cases in the package's order and each Case's Evidence by sequence, until the next would pass
 * the package's limit of file bytes; that one and every later one are left out, so which files a
 * package holds depends only on the bundle.
 */

/** The most file bytes one package holds: the ZIP is built in memory in the worker. */
const MAX_PACKAGE_FILE_BYTES = 256 * 1024 * 1024;
/** The limit as the package prints it. */
export const PACKAGE_FILE_LIMIT_TEXT = "256 MB";

/** One file the package holds, by its stored File. */
export interface PackageFile {
  fileId: string;
  sha256: string;
  sizeBytes: number;
  path: string;
  contentType: string;
}

export interface PackageFilePlan {
  /** The bundle with each Document's `bytes_*` fields set. */
  bundle: AuditBundle;
  /** What to read, sorted by path. */
  files: PackageFile[];
  /** Asked for and left out at the limit, in Evidence order. */
  leftOut: { sha256: string; size_bytes: number }[];
}

/** Characters no file name in the package keeps: separators, controls, and what Windows refuses. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
const UNSAFE = /[\u0000-\u001f\u007f/\\:*?"<>|]/g;
const MAX_NAME = 100;

/** Trailing dots and spaces, which Windows strips from a name it extracts. */
const TRAILING = /[. ]+$/;

/**
 * `files/<sha256>-<name>`: the original name with unsafe characters as `_`, at most 100 characters,
 * keeping its extension, so the path is a valid ZIP path and opens on any system. Characters are
 * counted and cut whole, never a surrogate pair apart, and the name never ends in a dot or a space,
 * so the name extracted on any system is the manifest's path (quality B-5).
 */
export function packageFilePath(sha256: string, originalName: string): string {
  let name = originalName.replace(UNSAFE, "_").trim().replace(TRAILING, "") || "file";
  const chars = Array.from(name);
  if (chars.length > MAX_NAME) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    const stem = chars.slice(0, MAX_NAME - Array.from(ext).length).join("");
    name = (stem.replace(TRAILING, "") || "file") + ext;
  }
  return `files/${sha256}-${name}`;
}

type Document = NonNullable<AuditBundle["cases"][number]["evidence"][number]["document"]>;

/** Decides which cited files the package holds, and marks each Document with what it decided. */
export function planPackageFiles(
  bundle: AuditBundle,
  options: { include: boolean; limitBytes?: number },
): PackageFilePlan {
  const limit = options.limitBytes ?? MAX_PACKAGE_FILE_BYTES;
  const chosen = new Map<string, PackageFile | null>();
  const leftOut: PackageFilePlan["leftOut"] = [];
  let total = 0;
  let full = false;
  const decide = (d: Document): Document => {
    if (!options.include)
      return { ...d, bytes_included: false, bytes_path: null, bytes_left_out: "not_asked" };
    const sha = d.file.sha256;
    if (!chosen.has(sha)) {
      if (!full && total + d.file.size_bytes <= limit) {
        total += d.file.size_bytes;
        chosen.set(sha, {
          fileId: d.file.id,
          sha256: sha,
          sizeBytes: d.file.size_bytes,
          path: packageFilePath(sha, d.file.original_name),
          contentType: d.file.content_type,
        });
      } else {
        full = true;
        chosen.set(sha, null);
        leftOut.push({ sha256: sha, size_bytes: d.file.size_bytes });
      }
    }
    const file = chosen.get(sha);
    return file
      ? { ...d, bytes_included: true, bytes_path: file.path, bytes_left_out: null }
      : { ...d, bytes_included: false, bytes_path: null, bytes_left_out: "over_limit" };
  };
  const cases = bundle.cases.map((c) => ({
    ...c,
    evidence: c.evidence.map((x) => (x.document ? { ...x, document: decide(x.document) } : x)),
  }));
  const files = [...chosen.values()]
    .filter((f): f is PackageFile => f !== null)
    .sort((a, b) => byCodeUnit(a.path, b.path));
  return { bundle: { ...bundle, cases }, files, leftOut };
}

export async function readAll(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Reads each planned file from storage and checks it is the bytes its File recorded. A missing or
 * changed file fails the package: a package never holds bytes other than those cited.
 */
export async function readPackageFiles(
  storage: Pick<StoragePort, "read">,
  files: readonly PackageFile[],
  keyOf: (fileId: string) => string,
): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  for (const f of files) {
    const body = await storage.read(keyOf(f.fileId));
    if (!body) throw new Error(`The stored bytes of file ${f.fileId} are missing.`);
    const data = await readAll(body);
    if (sha256Hex(data) !== f.sha256 || data.byteLength !== f.sizeBytes) {
      throw new Error(`The stored bytes of file ${f.fileId} do not match its SHA-256.`);
    }
    entries.push({ path: f.path, data, contentType: f.contentType });
  }
  return entries;
}
