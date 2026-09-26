import type {
  Clock,
  DocumentSourcePort,
  EmailPort,
  IdentityPort,
  KmsPort,
  OutboundEmail,
  Ports,
  StoragePort,
} from "@ofrecord/ports";
import { PortError } from "@ofrecord/ports";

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

export function memoryStorage(
  clock: Clock,
): StoragePort & { objects: Map<string, { bytes: Uint8Array; contentType: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const collect = async (body: Uint8Array | ReadableStream<Uint8Array>) => {
    if (body instanceof Uint8Array) return body;
    const chunks: Uint8Array[] = [];
    for await (const c of body) chunks.push(c);
    return new Uint8Array(Buffer.concat(chunks));
  };
  return {
    objects,
    async put(key, body, contentType) {
      objects.set(key, { bytes: await collect(body), contentType });
    },
    async head(key) {
      const o = objects.get(key);
      return o ? { sizeBytes: o.bytes.byteLength, contentType: o.contentType } : null;
    },
    async read(key) {
      const o = objects.get(key);
      return o ? streamOf(o.bytes) : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async signedUploadUrl({ key, contentType, ttlSeconds }) {
      return {
        url: `memory://upload/${key}`,
        method: "PUT",
        headers: { "Content-Type": contentType },
        expiresAt: new Date(clock.now().getTime() + ttlSeconds * 1000),
      };
    },
    async signedDownloadUrl({ key }) {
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

export function memorySource(
  files: Record<string, { name: string; bytes: Uint8Array; contentType: string }> = {},
): DocumentSourcePort & { files: typeof files } {
  const version = (b: Uint8Array) => `v-${b.byteLength}-${Array.from(b.slice(0, 4)).join(".")}`;
  return {
    files,
    provider: "memory",
    async list({ account }) {
      return {
        items: Object.entries(files).map(([id, f]) => ({
          id,
          name: f.name,
          kind: "file" as const,
          version: version(f.bytes),
          contentType: f.contentType,
          sizeBytes: f.bytes.byteLength,
        })),
        ...(account ? {} : {}),
      };
    },
    async head({ itemId }) {
      const f = files[itemId];
      return f ? { version: version(f.bytes) } : null;
    },
    async fetch({ account, itemId, version: wanted }) {
      const f = files[itemId];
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

export function fakePorts(clock: Clock) {
  const storage = memoryStorage(clock);
  const email = recordingEmail();
  const source = memorySource();
  const ports: Ports = {
    clock,
    identity: staticIdentity,
    email,
    storage,
    kms: memoryKms(),
    documentSources: { memory: source },
  };
  return { ports, storage, email, source };
}
