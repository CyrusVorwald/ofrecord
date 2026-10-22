import { createHash, hash as digest } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, join, posix, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { DocumentSourcePort, SourceItem } from "@ofrecord/ports";
import { PortError } from "@ofrecord/ports";

/**
 * A folder on the local disk as a document source. Item ids are POSIX-relative paths under the root;
 * a file's version is the SHA-256 of its bytes, so fetching "that exact version" re-reads and checks.
 */
export interface LocalFolderSourceOptions {
  root: string;
  /** A larger file is refused unread: the upload maximum, which the profile passes. */
  maxBytes: number;
}

const contentTypes: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

export const contentTypeFor = (name: string) =>
  contentTypes[extname(name).toLowerCase()] ?? "application/octet-stream";

const validId = (id: string) =>
  id.length > 0 &&
  !id.includes("\0") &&
  !id.includes("\\") &&
  !posix.isAbsolute(id) &&
  id.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !s.startsWith("."));

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

export function localFolderSource({
  root,
  maxBytes,
}: LocalFolderSourceOptions): DocumentSourcePort {
  let realRoot: string | undefined;
  const rootPath = async () => {
    if (realRoot) return realRoot;
    try {
      realRoot = await realpath(root);
    } catch (cause) {
      throw new PortError("provider_error", "The document folder is not available.", { cause });
    }
    return realRoot;
  };

  /** The real path of an item, refusing anything that leaves the root or misspells its path. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  async function locate(id: string | undefined, forFile: boolean) {
    if (id !== undefined && !validId(id)) {
      throw new PortError("invalid_item", "That item id is not valid.");
    }
    const base = await rootPath();
    const candidate = id === undefined ? base : resolve(base, ...id.split("/"));
    let real: string;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      real = await realpath(candidate);
      info = await stat(real);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ENAMETOOLONG") {
        throw new PortError("not_found", "That item is not in the folder.");
      }
      throw error;
    }
    if (real !== base && !real.startsWith(base + sep)) {
      throw new PortError("invalid_item", "That item id is not valid.");
    }
    // Only the real spelling of a path names its item, so a file has one id where names fold case.
    const spelt = relative(base, real).split(sep).join("/") === (id ?? "");
    if (!spelt || (forFile ? !info.isFile() : !info.isDirectory())) {
      throw new PortError("not_found", "That item is not in the folder.");
    }
    return { real, info };
  }

  async function describe(id: string, real: string): Promise<SourceItem> {
    const info = await stat(real);
    return {
      id,
      name: basename(real),
      kind: "file",
      version: await sha256(real),
      contentType: contentTypeFor(real),
      sizeBytes: info.size,
      modifiedAt: info.mtime,
    };
  }

  return {
    provider: "local",
    async list({ parentId, cursor, limit }) {
      const { real } = await locate(parentId, false);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
        throw new PortError("invalid_input", "That page size is not valid.");
      }
      const entries = (await readdir(real, { withFileTypes: true })).filter(
        (e) => !e.name.startsWith(".") && !e.name.includes("\\") && (e.isDirectory() || e.isFile()),
      );
      const idOf = (name: string) => (parentId === undefined ? name : `${parentId}/${name}`);
      // Folders first, then files, each by name in code-unit order. A cursor is the key of the last
      // item read, so a page starts after it in a fresh listing whatever changed in between.
      const all = entries
        .map((e) => ({ key: `${e.isDirectory() ? 0 : 1}:${e.name}`, entry: e }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      if (cursor && !/^[01]:./.test(cursor)) {
        throw new PortError("invalid_input", "That cursor is not valid.");
      }
      const after = cursor ? all.findIndex((a) => a.key > cursor) : 0;
      const start = after === -1 ? all.length : after;
      const end = Math.min(start + (limit ?? 100), all.length);
      // Only the page's files are hashed.
      const items = await Promise.all(
        all
          .slice(start, end)
          .map(({ entry: e }) =>
            e.isDirectory()
              ? { id: idOf(e.name), name: e.name, kind: "folder" as const }
              : describe(idOf(e.name), join(real, e.name)),
          ),
      );
      return end < all.length ? { items, nextCursor: all[end - 1]?.key as string } : { items };
    },
    async head({ itemId }) {
      try {
        const { real } = await locate(itemId, true);
        return { version: await sha256(real) };
      } catch (error) {
        if (error instanceof PortError && error.code === "not_found") return null;
        throw error;
      }
    },
    async fetch({ itemId, version }) {
      const { real, info } = await locate(itemId, true);
      // The file is read whole, so it is held to the upload maximum the profile passes.
      if (info.size > maxBytes) {
        throw new PortError(
          "invalid_item",
          `That file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB, the most an upload may be.`,
        );
      }
      // The bytes checked are the bytes returned, so a write in between cannot pass as this version.
      const bytes = await readFile(real);
      if (digest("sha256", bytes) !== version) {
        throw new PortError("version_changed", "The file has changed since that version.");
      }
      return {
        body: new Blob([bytes]).stream(),
        name: basename(real),
        contentType: contentTypeFor(real),
        version,
      };
    },
  };
}
