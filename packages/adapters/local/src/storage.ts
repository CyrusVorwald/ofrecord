import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type Clock,
  isStorageKey,
  PortError,
  type SignedUpload,
  type StoragePort,
} from "@ofrecord/ports";

/**
 * Files on the local disk, with signed upload and download URLs served by this process through the
 * `http` surface. Objects live under `root/objects/<key>`; the content type under `root/meta/<key>`.
 * The signature covers method, key, expiry, and, for uploads, content type and size limit, each
 * part framed so no value can run into the next. Every download is an attachment in a sandbox, so a
 * File never runs as a page on the app's origin.
 */
export interface LocalStorageOptions {
  root: string;
  /** Origin the browser reaches this process at, such as http://localhost:3000. No path. */
  publicBaseUrl: string;
  /** Mount point of the HTTP surface. */
  path?: `/${string}`;
  /** HMAC key for signed URLs. */
  secret: Uint8Array | string;
  clock: Clock;
}

/** An RFC 9110 media type: two tokens and optional parameters, no control characters. */
const token = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const mediaType = new RegExp(
  `^${token}\\/${token}(?:[ \\t]*;[ \\t]*${token}=(?:${token}|"[^"\\\\\\p{Cc}]*"))*$`,
  "u",
);

const okKey = (key: string) => {
  if (!isStorageKey(key)) throw new PortError("invalid_key", "That storage key is not valid.");
  return key;
};

const okContentType = (contentType: string) => {
  if (!mediaType.test(contentType) || contentType.length > 255) {
    throw new PortError("invalid_input", "That content type is not valid.");
  }
  return contentType;
};

/** A body larger than the signed limit; the partial write is removed. */
class TooLarge extends Error {}

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** RFC 8187 `ext-value` encoding for `filename*`. */
const extValue = (name: string) =>
  `UTF-8''${encodeURIComponent(name).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;

const toWeb = (readable: Readable) => Readable.toWeb(readable) as ReadableStream<Uint8Array>;

export function localStorage(options: LocalStorageOptions): StoragePort {
  const path = options.path ?? "/storage";
  const origin = new URL(options.publicBaseUrl);
  if (origin.pathname !== "/" || origin.search || origin.hash) {
    throw new Error("The public URL for local storage must be an origin with no path.");
  }
  const base = origin.origin;
  const secret = typeof options.secret === "string" ? Buffer.from(options.secret) : options.secret;
  const objectPath = (key: string) => join(options.root, "objects", key);
  const metaPath = (key: string) => join(options.root, "meta", key);
  const now = () => Math.floor(options.clock.now().getTime() / 1000);

  const sign = (parts: string[]) =>
    createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
  const verify = (parts: string[], signature: string | null) => {
    if (!signature) return false;
    const expected = Buffer.from(sign(parts));
    const given = Buffer.from(signature);
    return expected.byteLength === given.byteLength && timingSafeEqual(expected, given);
  };

  async function writeObject(
    key: string,
    body: Uint8Array | ReadableStream<Uint8Array>,
    contentType: string,
    maxSizeBytes?: number,
  ): Promise<number> {
    const target = objectPath(key);
    await mkdir(dirname(target), { recursive: true });
    await mkdir(dirname(metaPath(key)), { recursive: true });
    const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    let size = 0;
    try {
      if (body instanceof Uint8Array) {
        size = body.byteLength;
        if (maxSizeBytes !== undefined && size > maxSizeBytes) throw new TooLarge();
        await writeFile(temp, body);
      } else {
        const counter = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            size += chunk.byteLength;
            if (maxSizeBytes !== undefined && size > maxSizeBytes) throw new TooLarge();
            controller.enqueue(chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(body.pipeThrough(counter) as never),
          createWriteStream(temp),
        );
      }
      await writeFile(metaPath(key), JSON.stringify({ contentType }));
      // A signed upload claims the key once: a link fails where it exists, where a rename replaces.
      if (maxSizeBytes === undefined) await rename(temp, target);
      else {
        await link(temp, target);
        await rm(temp);
      }
      return size;
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  const exists = (key: string) =>
    access(objectPath(key)).then(
      () => true,
      () => false,
    );

  /** The size and content type of a stored object, for the download surface. */
  async function head(key: string): Promise<{ sizeBytes: number; contentType: string } | null> {
    try {
      const [s, meta] = await Promise.all([stat(objectPath(key)), readFile(metaPath(key), "utf8")]);
      return {
        sizeBytes: s.size,
        contentType: (JSON.parse(meta) as { contentType: string }).contentType,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  const storage: StoragePort = {
    async put(key, body, contentType) {
      await writeObject(okKey(key), body, okContentType(contentType));
    },
    async read(key) {
      okKey(key);
      if (!(await exists(key))) return null;
      return toWeb(createReadStream(objectPath(key)));
    },
    async delete(key) {
      okKey(key);
      await rm(objectPath(key), { force: true });
      await rm(metaPath(key), { force: true });
    },
    async signedUploadUrl({ key, contentType, maxSizeBytes, ttlSeconds }) {
      okKey(key);
      okContentType(contentType);
      if (!Number.isInteger(maxSizeBytes) || maxSizeBytes < 0) {
        throw new PortError("invalid_input", "That size limit is not valid.");
      }
      const exp = now() + ttlSeconds;
      const max = String(maxSizeBytes);
      const url = new URL(`${base}${path}/${key}`);
      url.searchParams.set("exp", String(exp));
      url.searchParams.set("ct", contentType);
      url.searchParams.set("max", max);
      url.searchParams.set("sig", sign(["PUT", key, String(exp), contentType, max]));
      const upload: SignedUpload = {
        url: url.toString(),
        method: "PUT",
        headers: { "Content-Type": contentType },
        expiresAt: new Date(exp * 1000),
      };
      return upload;
    },
    async signedDownloadUrl({ key, ttlSeconds, filename }) {
      okKey(key);
      const exp = now() + ttlSeconds;
      const name = filename ?? "";
      const url = new URL(`${base}${path}/${key}`);
      url.searchParams.set("exp", String(exp));
      if (name) url.searchParams.set("name", name);
      url.searchParams.set("sig", sign(["GET", key, String(exp), name]));
      return url.toString();
    },
    http: { path, fetch: handle },
  };

  /** The signed-URL surface: one handler per method, each verifying its own signature first. */
  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const prefix = `${path}/`;
    if (!url.pathname.startsWith(prefix)) return text(404, "Not found.");
    let key: string;
    try {
      key = decodeURIComponent(url.pathname.slice(prefix.length));
    } catch {
      return text(400, "That storage key is not valid.");
    }
    if (!isStorageKey(key)) return text(400, "That storage key is not valid.");
    const expRaw = url.searchParams.get("exp") ?? "";
    if (!/^\d{1,12}$/.test(expRaw) || Number(expRaw) < now()) {
      return text(403, "This link has expired.");
    }
    const signed = { key, expRaw, sig: url.searchParams.get("sig"), url };
    if (request.method === "PUT") return handleUpload(request, signed);
    if (request.method === "GET" || request.method === "HEAD")
      return handleDownload(request, signed);
    return text(405, "Method not allowed.");
  }

  interface SignedRequest {
    key: string;
    expRaw: string;
    sig: string | null;
    url: URL;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  async function handleUpload(request: Request, { key, expRaw, sig, url }: SignedRequest) {
    const ct = url.searchParams.get("ct") ?? "";
    const max = url.searchParams.get("max") ?? "";
    if (!verify(["PUT", key, expRaw, ct, max], sig)) return text(403, "This link is not valid.");
    if ((request.headers.get("content-type") ?? "") !== ct) {
      return text(415, "The upload must use the content type it was signed for.");
    }
    const used = () => text(409, "This link has already been used.");
    // Saves streaming a body the link can no longer store; the link below is what makes it once.
    if (await exists(key)) return used();
    const maxSizeBytes = Number(max);
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > maxSizeBytes) return text(413, "The upload is larger than allowed.");
    if (!request.body) return text(400, "The upload has no body.");
    try {
      await writeObject(key, request.body, ct, maxSizeBytes);
    } catch (error) {
      if (error instanceof TooLarge) return text(413, "The upload is larger than allowed.");
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return used();
      throw error;
    }
    return new Response(null, { status: 204 });
  }

  async function handleDownload(request: Request, { key, expRaw, sig, url }: SignedRequest) {
    const name = url.searchParams.get("name") ?? "";
    if (!verify(["GET", key, expRaw, name], sig)) return text(403, "This link is not valid.");
    // The stream is opened before the metadata is read, so an object removed in between never
    // answers with headers and no body.
    const body = request.method === "GET" ? await storage.read(key) : null;
    const object = await head(key);
    if (!object || (request.method === "GET" && !body)) {
      await body?.cancel();
      return text(404, "Not found.");
    }
    const download = name || basename(key);
    const ascii = download.replace(/[^ -~]/g, "_").replace(/["\\]/g, "_");
    const headers: Record<string, string> = {
      "content-type": object.contentType,
      "content-length": String(object.sizeBytes),
      "content-disposition": `attachment; filename="${ascii}"; filename*=${extValue(download)}`,
      "content-security-policy": "sandbox",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    };
    return new Response(body, { status: 200, headers });
  }

  return storage;
}
