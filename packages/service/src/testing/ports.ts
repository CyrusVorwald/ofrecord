import { createHash } from "node:crypto";
import type {
  Clock,
  DocumentProcessingPort,
  DocumentSourcePort,
  EmailPort,
  IdentityPort,
  KmsPort,
  OutboundEmail,
  PdfRendererPort,
  PdfRenderOptions,
  Ports,
  StoragePort,
} from "@ofrecord/ports";
import { cleanText, isStorageKey, isTextType, mediaType, PortError } from "@ofrecord/ports";
import { fillPageNumbers, htmlText, textPdf } from "@ofrecord/ports/testing";

/** In-memory ports for service tests; the adapters have their own suites. */
const streamOf = (bytes: Uint8Array) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

export function fakeClock(start = new Date("2026-06-01T09:00:00Z")) {
  let t = start.getTime();
  const clock: Clock & { advance(ms: number): void; set(d: Date): void } = {
    now: () => new Date(t),
    advance: (ms) => {
      t += ms;
    },
    set: (d) => {
      t = d.getTime();
    },
  };
  return clock;
}

/** An in-memory store that refuses keys as every adapter does; its signed URLs are never fetched. */
export function memoryStorage(
  clock: Clock,
): StoragePort & { objects: Map<string, { bytes: Uint8Array; contentType: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const checked = (key: string) => {
    if (!isStorageKey(key)) throw new PortError("invalid_key", "That is not a storage key.");
    return key;
  };
  const collect = async (body: Uint8Array | ReadableStream<Uint8Array>) => {
    if (body instanceof Uint8Array) return body;
    const chunks: Uint8Array[] = [];
    for await (const c of body) chunks.push(c);
    return new Uint8Array(Buffer.concat(chunks));
  };
  return {
    objects,
    async put(key, body, contentType) {
      objects.set(checked(key), { bytes: await collect(body), contentType });
    },
    async head(key) {
      const o = objects.get(checked(key));
      return o ? { sizeBytes: o.bytes.byteLength, contentType: o.contentType } : null;
    },
    async read(key) {
      const o = objects.get(checked(key));
      return o ? streamOf(o.bytes) : null;
    },
    async delete(key) {
      objects.delete(checked(key));
    },
    async signedUploadUrl({ key, contentType, ttlSeconds }) {
      checked(key);
      return {
        url: `memory://upload/${key}`,
        method: "PUT",
        headers: { "Content-Type": contentType },
        expiresAt: new Date(clock.now().getTime() + ttlSeconds * 1000),
      };
    },
    async signedDownloadUrl({ key }) {
      checked(key);
      return `memory://download/${key}`;
    },
  };
}

export function recordingEmail(): EmailPort & { sent: OutboundEmail[] } {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
      return { providerMessageId: `m-${sent.length}` };
    },
  };
}

export const staticIdentity: IdentityPort = {
  async beginSignIn() {
    return { url: "https://idp.test/authorize", state: "s", nonce: "n", codeVerifier: "v" };
  },
  async completeSignIn() {
    throw new PortError("provider_error", "Not available in tests.");
  },
  async signOutUrl() {
    return null;
  },
};

export function memoryKms(secrets: Record<string, string> = {}): KmsPort {
  return {
    keyId: "memory",
    async encrypt({ plaintext }) {
      return plaintext;
    },
    async decrypt({ ciphertext }) {
      return ciphertext;
    },
    async getSecret(name) {
      const v = secrets[name];
      if (v === undefined)
        throw new PortError("unknown_secret", `No secret named ${name} is configured.`);
      return v;
    },
  };
}

/** A file in the memory source: at the root, or inside the folder `parentId` names. */
export interface MemoryFile {
  name: string;
  bytes: Uint8Array;
  contentType: string;
  parentId?: string;
}

/**
 * A document source over files the tests change by hand, with folders. An item id is one path
 * segment of letters, digits, dots, dashes, and underscores, never `.` or `..`; anything else is
 * refused as `invalid_item`. A version is derived from the bytes, so rewriting a file changes it.
 */
export function memorySource(
  files: Record<string, MemoryFile> = {},
  folders: Record<string, { name: string; parentId?: string }> = {},
): DocumentSourcePort & { files: typeof files; folders: typeof folders } {
  const version = (b: Uint8Array) =>
    `v-${b.byteLength}-${Array.from(b.slice(0, 4)).join(".")}-${createHash("sha256").update(b).digest("hex").slice(0, 12)}`;
  const checked = (itemId: string) => {
    if (!/^[A-Za-z0-9._-]+$/.test(itemId) || itemId === "." || itemId === "..")
      throw new PortError("invalid_item", "That is not an item id.");
    return itemId;
  };
  return {
    files,
    folders,
    provider: "memory",
    async list({ parentId }) {
      if (parentId !== undefined && !(checked(parentId) in folders))
        throw new PortError("not_found", "That folder is not in the source.");
      const inside = (p: string | undefined) => p === parentId;
      return {
        items: [
          ...Object.entries(folders)
            .filter(([, f]) => inside(f.parentId))
            .map(([id, f]) => ({ id, name: f.name, kind: "folder" as const })),
          ...Object.entries(files)
            .filter(([, f]) => inside(f.parentId))
            .map(([id, f]) => ({
              id,
              name: f.name,
              kind: "file" as const,
              version: version(f.bytes),
              contentType: f.contentType,
              sizeBytes: f.bytes.byteLength,
            })),
        ],
      };
    },
    async head({ itemId }) {
      const f = files[checked(itemId)];
      return f ? { version: version(f.bytes) } : null;
    },
    async fetch({ account, itemId, version: wanted }) {
      const f = files[checked(itemId)];
      if (!f) throw new PortError("not_found", "That item is not in the folder.");
      if (version(f.bytes) !== wanted) {
        throw new PortError("version_changed", "The file has changed since that version.");
      }
      return {
        body: streamOf(f.bytes),
        name: f.name,
        contentType: f.contentType,
        sizeBytes: f.bytes.byteLength,
        version: wanted,
        account,
      };
    },
  };
}

/**
 * Text extraction without a parser: text types decode as UTF-8, and a PDF answers the strings its
 * content streams show with `Tj`, one per line, which is what `minimalPdf` writes. Anything else,
 * and a PDF with no such strings, is unsupported. `failing` makes every call throw a retryable
 * error; `calls` counts them; `hold`, when set, is awaited before each call reads its bytes, so a
 * test can pause an extraction where it runs.
 */
export function fakeDocumentProcessing(): DocumentProcessingPort & {
  failing: boolean;
  calls: number;
  hold: (() => Promise<void>) | null;
} {
  const fake = {
    failing: false,
    calls: 0,
    hold: null as (() => Promise<void>) | null,
    async extractText({
      body,
      contentType,
    }: {
      body: ReadableStream<Uint8Array>;
      contentType: string;
    }) {
      fake.calls++;
      if (fake.hold) await fake.hold();
      const chunks: Uint8Array[] = [];
      for await (const c of body) chunks.push(c);
      const bytes = Buffer.concat(chunks);
      if (fake.failing) throw new PortError("provider_error", "The text service is away.");
      if (isTextType(contentType)) return { text: cleanText(bytes.toString("utf8")) };
      if (mediaType(contentType) !== "application/pdf") return { unsupported: true as const };
      const lines = [...bytes.toString("latin1").matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) =>
        (m[1] ?? "").replace(/\\(.)/g, "$1"),
      );
      return lines.length ? { text: lines.join("\n") } : { unsupported: true as const };
    },
  };
  return fake;
}

/** A line broken at spaces into lines of at most `width` characters, as a page would wrap it. */
function wrap(line: string, width: number): string[] {
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    if (current && current.length + 1 + word.length > width) {
      out.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) out.push(current);
  return out;
}

/**
 * A PDF renderer without a browser: the HTML's visible text wrapped at ninety characters and laid
 * out a fixed number of lines per page, each page with its header and footer filled in, as a
 * text-only PDF. The same HTML always gives the same bytes. `failing` makes every render refuse
 * with `render_failed`; `calls` counts renders and `lastHtml` keeps the last page asked for;
 * `hold`, when set, is awaited at the start of each render, so a test can pause one where it runs.
 */
export function staticPdfRenderer(linesPerPage = 45): PdfRendererPort & {
  failing: boolean;
  calls: number;
  lastHtml: string | null;
  hold: (() => Promise<void>) | null;
} {
  const fake = {
    failing: false,
    calls: 0,
    lastHtml: null as string | null,
    hold: null as (() => Promise<void>) | null,
    async render(html: string, options: PdfRenderOptions) {
      fake.calls++;
      fake.lastHtml = html;
      if (fake.hold) await fake.hold();
      if (fake.failing) throw new PortError("render_failed", "The PDF could not be rendered.");
      const body = htmlText(html).flatMap((line) => wrap(line, 90));
      const chunks: string[][] = [];
      for (let i = 0; i < body.length; i += linesPerPage)
        chunks.push(body.slice(i, i + linesPerPage));
      if (chunks.length === 0) chunks.push([]);
      const pages = chunks.map((lines, i) => [
        ...htmlText(fillPageNumbers(options.headerHtml ?? "", i + 1, chunks.length)),
        ...lines,
        ...htmlText(fillPageNumbers(options.footerHtml ?? "", i + 1, chunks.length)),
      ]);
      return textPdf(pages, options.format);
    },
    async close() {},
  };
  return fake;
}

export function fakePorts(clock: Clock, options: { pdfRenderer?: PdfRendererPort } = {}) {
  const storage = memoryStorage(clock);
  const email = recordingEmail();
  const source = memorySource();
  const documentProcessing = fakeDocumentProcessing();
  const staticPdf = staticPdfRenderer();
  const pdfRenderer = options.pdfRenderer ?? staticPdf;
  const ports: Ports = {
    clock,
    identity: staticIdentity,
    email,
    storage,
    kms: memoryKms(),
    documentSources: { memory: source },
    documentProcessing,
    pdfRenderer,
  };
  /** `staticPdf` is the fake; `ports.pdfRenderer` is it unless the caller passed a real one. */
  return { ports, storage, email, source, documentProcessing, staticPdf };
}
