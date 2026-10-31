import type { StoragePort } from "@ofrecord/ports";
import type { AuditBundle } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { deflateSaves, measure, storedUntried, TRIAL_BYTES, type ZipWriter } from "../zip.ts";

/**
 * The bytes of the Document Versions cited as Evidence, in the package under `files/`
 * (docs/audit-package.md, Files; ADR 0017, Evidence bytes first): an auditor reads what each decider
 * read. Each distinct SHA-256 goes in once, every one the package cites: they are streamed into the
 * ZIP from storage, never held whole (quality B-3), so the package's one bound is the 4 GiB a ZIP
 * without ZIP64 holds.
 */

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

/** Lists the cited files the package holds, and marks each Document with where, or that none was asked. */
export function planPackageFiles(
  bundle: AuditBundle,
  options: { include: boolean },
): PackageFilePlan {
  const chosen = new Map<string, PackageFile>();
  const decide = (d: Document): Document => {
    if (!options.include)
      return { ...d, bytes_included: false, bytes_path: null, bytes_left_out: "not_asked" };
    const sha = d.file.sha256;
    const file = chosen.get(sha) ?? {
      fileId: d.file.id,
      sha256: sha,
      sizeBytes: d.file.size_bytes,
      path: packageFilePath(sha, d.file.original_name),
      contentType: d.file.content_type,
    };
    chosen.set(sha, file);
    return { ...d, bytes_included: true, bytes_path: file.path, bytes_left_out: null };
  };
  const cases = bundle.cases.map((c) => ({
    ...c,
    evidence: c.evidence.map((x) => (x.document ? { ...x, document: decide(x.document) } : x)),
  }));
  const files = [...chosen.values()].sort((a, b) => byCodeUnit(a.path, b.path));
  return { bundle: { ...bundle, cases }, files };
}

export async function readAll(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/**
 * Streams each cited file from storage into the package's ZIP, one chunk at a time, by the ZIP's
 * method rule: a kind known to be compressed is stored untried, and any other file is deflated when
 * deflating its first 64 KiB saves 5 percent, else stored, the trial alone deciding, so the bytes
 * stay a function of the inputs. Each file is read twice: once to measure its size, CRC and
 * SHA-256, checked against its File before anything is written, keeping the trial's first 64 KiB;
 * and once into the ZIP, deflated with its SHA-256 and size checked again after, or stored and
 * checked as it passes, so a stored entry's CRC is in its local header for readers that refuse one
 * with a data descriptor.
 * A missing or changed file fails the package: a package never holds bytes other than those cited.
 */
export async function addCitedFiles(
  zip: Pick<ZipWriter, "addStored" | "addDeflated">,
  storage: Pick<StoragePort, "read">,
  files: readonly PackageFile[],
  keyOf: (fileId: string) => string,
): Promise<void> {
  for (const f of files) {
    const bytes = async () => {
      const body = await storage.read(keyOf(f.fileId));
      if (!body) throw new Error(`The stored bytes of file ${f.fileId} are missing.`);
      return body;
    };
    const changed = () =>
      new Error(`The stored bytes of file ${f.fileId} do not match its SHA-256.`);
    // One read measures the file and keeps the trial's bytes; a second writes it (diff review).
    const untried = storedUntried(f.path, f.contentType);
    const known = await measure(await bytes(), untried ? 0 : TRIAL_BYTES);
    if (known.sha256 !== f.sha256 || known.size !== f.sizeBytes) throw changed();
    if (!untried && deflateSaves(known.leading)) {
      const written = await zip.addDeflated(f.path, await bytes());
      if (written.sha256 !== f.sha256 || written.size !== f.sizeBytes) throw changed();
      continue;
    }
    await zip.addStored(f.path, known, await bytes());
  }
}
