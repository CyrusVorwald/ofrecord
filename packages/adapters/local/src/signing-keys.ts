import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromPem, PortError, pem, type SigningKey, selfSignedCertificate } from "@ofrecord/ports";

/**
 * Signing keys held on disk, one ECDSA P-256 key per `<name>.key.pem` (PKCS #8, mode 0600) beside
 * its self-signed certificate `<name>.crt.pem`, whose start is when the key came into use.
 * Development only, as the AES key is: a cloud KMS never releases a private key. The newest key
 * signs; each older one is retired when the next came into use and stays to check what it signed.
 * Rotation adds a key and removes none.
 */

const KEY_SUFFIX = ".key.pem";
const CERT_SUFFIX = ".crt.pem";
const FIRST = "first";

interface HeldKey extends SigningKey {
  privateKey: KeyObject;
}

/** Writes `bytes` to `path` unless a file is already there; true when this call wrote it. */
function placeOnce(path: string, bytes: string, mode: number): boolean {
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(temp, bytes, { mode, flag: "wx" });
    linkSync(temp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  } finally {
    rmSync(temp, { force: true });
  }
}

/** A key's certificate, issued once: another process's, if it placed one first. */
async function certify(dir: string, name: string, privateKey: KeyObject, now: Date) {
  const path = join(dir, `${name}${CERT_SUFFIX}`);
  const spki = new Uint8Array(createPublicKey(privateKey).export({ type: "spki", format: "der" }));
  const certificate = await selfSignedCertificate({
    spki,
    commonName: "OfRecord audit package seal",
    organization: "OfRecord",
    notBefore: now,
    sign: async (tbs) =>
      new Uint8Array(sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" })),
  });
  placeOnce(path, pem("CERTIFICATE", certificate), 0o644);
}

function readKey(dir: string, name: string): Omit<HeldKey, "retiredAt"> | null {
  let keyText: string;
  let certText: string;
  try {
    keyText = readFileSync(join(dir, `${name}${KEY_SUFFIX}`), "utf8");
    certText = readFileSync(join(dir, `${name}${CERT_SUFFIX}`), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const privateKey = createPrivateKey(keyText);
  const publicKey = new Uint8Array(
    createPublicKey(privateKey).export({ type: "spki", format: "der" }),
  );
  const certificates = fromPem("CERTIFICATE", certText);
  const [own] = certificates;
  if (!own) throw new Error(`${name}${CERT_SUFFIX} holds no certificate.`);
  return {
    id: createHash("sha256").update(publicKey).digest("hex"),
    algorithm: "ES256",
    publicKey,
    certificates,
    activeFrom: new X509Certificate(own).validFromDate,
    privateKey,
  };
}

/** The first key was made before any other; later names start with when they were made. */
const byCreation = (a: string, b: string): number => {
  const rank = (n: string) => (n === FIRST ? "" : n);
  return rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0;
};

export function localSigningKeys(dir: string, now: () => Date = () => new Date()) {
  const names = () => {
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith(KEY_SUFFIX))
        .map((f) => f.slice(0, -KEY_SUFFIX.length));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  };

  /** A new key under `name`, unless one is there; then its certificate. */
  const create = async (name: string) => {
    mkdirSync(dir, { recursive: true });
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    placeOnce(
      join(dir, `${name}${KEY_SUFFIX}`),
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      0o600,
    );
    const placed = readFileSync(join(dir, `${name}${KEY_SUFFIX}`), "utf8");
    await certify(dir, name, createPrivateKey(placed), now());
  };

  /** Every key, newest first, each older one retired when the next came into use. */
  const load = async (): Promise<HeldKey[]> => {
    if (names().length === 0) await create(FIRST);
    const held = names()
      .map((n) => ({ n, key: readKey(dir, n) }))
      .filter((k): k is { n: string; key: Omit<HeldKey, "retiredAt"> } => k.key !== null)
      .sort(
        (a, b) => b.key.activeFrom.getTime() - a.key.activeFrom.getTime() || byCreation(b.n, a.n),
      );
    return held.map(({ key }, i) => ({
      ...key,
      retiredAt: i === 0 ? null : (held[i - 1]?.key.activeFrom ?? null),
    }));
  };

  return {
    async list(): Promise<SigningKey[]> {
      return (await load()).map(({ privateKey: _, ...key }) => key);
    },
    async sign(keyId: string, data: Uint8Array): Promise<Uint8Array> {
      const key = (await load()).find((k) => k.id === keyId);
      if (!key) throw new PortError("unknown_key", "No signing key with that id is held.");
      if (key.retiredAt) throw new PortError("retired_key", "That signing key is retired.");
      return new Uint8Array(sign("sha256", data, { key: key.privateKey, dsaEncoding: "der" }));
    },
    /** Puts a new key in use; the one before it is retired from now and kept. */
    async rotate(): Promise<void> {
      await load();
      const at = now();
      const stamp = at.toISOString().replaceAll(/[-:.]/g, "");
      await create(`${stamp}-${randomBytes(4).toString("hex")}`);
    },
  };
}
