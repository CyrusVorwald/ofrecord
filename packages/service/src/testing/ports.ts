import { createHmac, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import type {
  Clock,
  DocumentProcessingPort,
  DocumentSourcePort,
  DomainRecordsPort,
  EmailPort,
  IdentityPort,
  KmsPort,
  OutboundEmail,
  PdfRendererPort,
  Ports,
  StoragePort,
  TimestampPort,
} from "@ofrecord/ports";
import {
  cleanText,
  isStorageKey,
  isTextType,
  mediaType,
  PortError,
  type SigningKey,
  selfSignedCertificate,
  simulatedFailure,
} from "@ofrecord/ports";
import {
  collect,
  layoutTextPdf,
  memoryTimestamps,
  minimalPdfLines,
  scriptedModel,
  streamOf,
} from "@ofrecord/ports/testing";
import { sha256Hex } from "../hash.ts";

/** The bytes as one chunk. */
const whole = (bytes: Uint8Array) => streamOf(bytes, bytes.byteLength);

/**
 * An in-memory store that refuses keys and content types as every adapter does. `fetch` takes a
 * browser's PUT to a signed upload URL and its GET of a signed download URL, as an adapter's own
 * surface would.
 */
export function memoryStorage(clock: Clock): StoragePort & {
  objects: Map<string, { bytes: Uint8Array; contentType: string }>;
  fetch(request: Request): Promise<Response>;
} {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  /** A download URL is signed over its key, expiry and name, as a cloud store signs one. */
  const secret = randomBytes(16);
  const signatureOf = (key: string, exp: string, name: string) =>
    createHmac("sha256", secret).update(`${key}\n${exp}\n${name}`).digest("hex");
  /** A browser's GET of a signed download URL: the object, under its name, while the URL holds. */
  const download = (key: string, signed: URLSearchParams) => {
    const o = objects.get(key);
    const exp = signed.get("exp") ?? "";
    const name = signed.get("name") ?? "";
    const genuine = signed.get("sig") === signatureOf(key, exp, name);
    if (!(o && genuine) || Number(exp) * 1000 < clock.now().getTime())
      return new Response(null, { status: 403 });
    return new Response(o.bytes, {
      headers: {
        "content-type": o.contentType,
        "content-disposition": `attachment; filename="${name || key.split("/").at(-1)}"`,
      },
    });
  };
  const checked = (key: string) => {
    if (!isStorageKey(key)) throw new PortError("invalid_key", "That is not a storage key.");
    return key;
  };
  const typed = (contentType: string) => {
    if (!/^[\w.+-]+\/[\w.+-]+(;\P{Cc}*)?$/u.test(contentType))
      throw new PortError("invalid_input", "That content type is not valid.");
    return contentType;
  };
  return {
    objects,
    async put(key, body, contentType) {
      const bytes = body instanceof Uint8Array ? body : await collect(body);
      objects.set(checked(key), { bytes, contentType: typed(contentType) });
    },
    async read(key) {
      const o = objects.get(checked(key));
      return o ? whole(o.bytes) : null;
    },
    async delete(key) {
      objects.delete(checked(key));
    },
    async signedUploadUrl({ key, contentType, maxSizeBytes, ttlSeconds }) {
      const expiresAt = new Date(clock.now().getTime() + ttlSeconds * 1000);
      const signed = { ct: typed(contentType), max: `${maxSizeBytes}`, exp: `${+expiresAt}` };
      const url = `memory://upload/${checked(key)}?${new URLSearchParams(signed)}`;
      return { url, method: "PUT", headers: { "Content-Type": contentType }, expiresAt };
    },
    async fetch(request) {
      const { host, pathname, searchParams: signed } = new URL(request.url);
      if (request.method === "GET" && host === "download")
        return download(pathname.slice(1), signed);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const contentType = request.headers.get("content-type") ?? "";
      const taken =
        Number(signed.get("exp")) >= clock.now().getTime() &&
        contentType === signed.get("ct") &&
        bytes.byteLength <= Number(signed.get("max")) &&
        !objects.has(pathname.slice(1));
      if (taken) objects.set(pathname.slice(1), { bytes, contentType });
      return new Response(null, { status: taken ? 204 : 403 });
    },
    // Expires as the local adapter's links do: `exp` is the clock's second plus the time to live.
    async signedDownloadUrl({ key, ttlSeconds, filename }) {
      const exp = String(Math.floor(clock.now().getTime() / 1000) + ttlSeconds);
      const name = filename ?? "";
      const signed = new URLSearchParams({ exp, ...(name ? { name } : {}) });
      signed.set("sig", signatureOf(checked(key), exp, name));
      return `memory://download/${key}?${signed}`;
    },
  };
}

export function recordingEmail(): EmailPort & { sent: OutboundEmail[] } {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    // Refuses every simulated failure's domain at send, keeping nothing: it posts no reports, where
    // the local adapter reports all but `refused.ofrecord.test` later (docs/deployment-profiles.md).
    async send(message) {
      if (message.to.length === 0)
        throw new PortError("provider_error", "The message names no recipient.");
      const simulated = simulatedFailure(message);
      if (simulated)
        return { refused: simulated.failure, permanent: simulated.permanent, said: simulated.said };
      sent.push(message);
      return { providerMessageId: `m-${sent.length}` };
    },
  };
}

const staticIdentity: IdentityPort = {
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

/** A signing key made in memory, with its self-signed certificate, from `activeFrom`. */
async function memorySigningKey(activeFrom: Date): Promise<SigningKey & { privateKey: KeyObject }> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const certificate = await selfSignedCertificate({
    spki,
    commonName: "OfRecord audit package seal",
    organization: "OfRecord tests",
    notBefore: activeFrom,
    sign: async (tbs) =>
      new Uint8Array(sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" })),
  });
  return {
    id: sha256Hex(spki),
    algorithm: "ES256",
    publicKey: spki,
    certificates: [certificate],
    activeFrom,
    retiredAt: null,
    privateKey,
  };
}

/** An encryption context in one order, so the same pairs bind the same seal. */
const boundTo = (context: Record<string, string> | undefined) =>
  JSON.stringify(Object.entries(context ?? {}).sort(([a], [b]) => a.localeCompare(b)));

/**
 * Encryption that is the identity, no secrets, and real ECDSA signing keys held in memory, the
 * first made on first use; `rotate` puts a new one in use from the given instant.
 */
export function memoryKms(): KmsPort & { rotate(at: Date): Promise<void> } {
  const keys: (SigningKey & { privateKey: KeyObject })[] = [];
  const held = async () => {
    if (keys.length === 0) keys.push(await memorySigningKey(new Date("2026-01-01T00:00:00Z")));
    return keys;
  };
  const publicOf = ({ privateKey: _, ...key }: SigningKey & { privateKey: KeyObject }) => key;
  return {
    // Bound to its context, as the KMS contract asks, so a test sees a seal opened under another.
    async encrypt({ plaintext, context }) {
      const sealed = { context: boundTo(context), data: Buffer.from(plaintext).toString("base64") };
      return new TextEncoder().encode(JSON.stringify(sealed));
    },
    async decrypt({ ciphertext, context }) {
      const sealed = (() => {
        try {
          return JSON.parse(new TextDecoder().decode(ciphertext)) as {
            context?: string;
            data?: string;
          };
        } catch {
          return {};
        }
      })();
      if (sealed.context !== boundTo(context) || typeof sealed.data !== "string")
        throw new PortError("invalid_ciphertext", "That was not sealed under this context.");
      return new Uint8Array(Buffer.from(sealed.data, "base64"));
    },
    async getSecret(name) {
      throw new PortError("unknown_secret", `No secret named ${name} is configured.`);
    },
    async signingKeys() {
      return (await held()).map(publicOf);
    },
    async sign({ keyId, data }) {
      const key = (await held()).find((k) => k.id === keyId);
      if (!key) throw new PortError("unknown_key", "No signing key with that id is held.");
      if (key.retiredAt) throw new PortError("retired_key", "That signing key is retired.");
      return new Uint8Array(sign("sha256", data, { key: key.privateKey, dsaEncoding: "der" }));
    },
    async rotate(at) {
      const current = (await held())[0];
      if (current) current.retiredAt = at;
      keys.unshift(await memorySigningKey(at));
    },
  };
}

/** The fake RFC 3161 authority, made on first use, stamping at the harness clock's time. */
export function lazyTimestamps(clock: Clock): TimestampPort {
  let port: Promise<TimestampPort> | undefined;
  return {
    authority: "timestamp.test",
    async timestamp(digest) {
      port ??= memoryTimestamps(() => clock.now());
      return (await port).timestamp(digest);
    },
    async validationData(chain) {
      port ??= memoryTimestamps(() => clock.now());
      return (await port).validationData(chain);
    },
  };
}

/** A file in the memory source: at the root, or inside the folder `parentId` names. */
interface MemoryFile {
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
    `v-${b.byteLength}-${Array.from(b.slice(0, 4)).join(".")}-${sha256Hex(b).slice(0, 12)}`;
  const checked = (itemId: string) => {
    if (!/^[A-Za-z0-9._-]+$/.test(itemId) || itemId === "." || itemId === "..")
      throw new PortError("invalid_item", "That is not an item id.");
    return itemId;
  };
  return {
    files,
    folders,
    provider: "memory",
    async list({ parentId, cursor, limit }) {
      if (parentId !== undefined && !(checked(parentId) in folders))
        throw new PortError("not_found", "That folder is not in the source.");
      const inside = (p: string | undefined) => p === parentId;
      const items = [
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
      ];
      const start = Number(cursor ?? 0);
      if (!/^\d+$/.test(cursor ?? "0") || start > items.length)
        throw new PortError("invalid_input", "That cursor is not valid.");
      const end = limit === undefined ? items.length : start + limit;
      return {
        items: items.slice(start, end),
        ...(end < items.length ? { nextCursor: String(end) } : {}),
      };
    },
    async head({ itemId }) {
      const f = files[checked(itemId)];
      return f ? { version: version(f.bytes) } : null;
    },
    async fetch({ itemId, version: wanted }) {
      const f = files[checked(itemId)];
      if (!f) throw new PortError("not_found", "That item is not in the folder.");
      if (version(f.bytes) !== wanted) {
        throw new PortError("version_changed", "The file has changed since that version.");
      }
      return {
        body: whole(f.bytes),
        name: f.name,
        contentType: f.contentType,
        version: wanted,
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
  const fake: ReturnType<typeof fakeDocumentProcessing> = {
    failing: false,
    calls: 0,
    hold: null,
    async extractText({ body, contentType }) {
      fake.calls++;
      if (fake.hold) await fake.hold();
      const bytes = Buffer.from(await collect(body));
      if (fake.failing) throw new PortError("provider_error", "The text service is away.");
      if (isTextType(contentType)) return { text: cleanText(bytes.toString("utf8")) };
      if (mediaType(contentType) !== "application/pdf") return { unsupported: true };
      const lines = minimalPdfLines(bytes);
      return lines.length ? { text: lines.join("\n") } : { unsupported: true };
    },
  };
  return fake;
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
  const fake: ReturnType<typeof staticPdfRenderer> = {
    failing: false,
    calls: 0,
    lastHtml: null,
    hold: null,
    async render(html, options) {
      fake.calls++;
      fake.lastHtml = html;
      if (fake.hold) await fake.hold();
      if (fake.failing) throw new PortError("render_failed", "The PDF could not be rendered.");
      return layoutTextPdf(html, options, { linesPerPage, wrapWidth: 90 });
    },
    async close() {},
  };
  return fake;
}

/** DNS TXT records a test publishes, by domain (owner, 22 October: a join domain's proof). */
function memoryDomainRecords() {
  const records = new Map<string, string[]>();
  const port: DomainRecordsPort = { txt: async (domain) => records.get(domain) ?? [] };
  return { port, publish: (domain: string, value: string) => records.set(domain, [value]) };
}

export function fakePorts(clock: Clock, options: { pdfRenderer?: PdfRendererPort } = {}) {
  const storage = memoryStorage(clock);
  const email = recordingEmail();
  const source = memorySource();
  const documentProcessing = fakeDocumentProcessing();
  const staticPdf = staticPdfRenderer();
  const pdfRenderer = options.pdfRenderer ?? staticPdf;
  const domainRecords = memoryDomainRecords();
  const ports: Ports = {
    clock,
    identity: staticIdentity,
    email,
    storage,
    kms: memoryKms(),
    documentSources: { memory: source },
    documentProcessing,
    pdfRenderer,
    model: scriptedModel(),
    timestamps: lazyTimestamps(clock),
    domainRecords: domainRecords.port,
  };
  /** `staticPdf` is the fake; `ports.pdfRenderer` is it unless the caller passed a real one. */
  return { ports, storage, email, source, documentProcessing, staticPdf, domainRecords };
}
