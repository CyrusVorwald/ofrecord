import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type KmsPort, PortError } from "@ofrecord/ports";
import { localSigningKeys } from "./signing-keys.ts";

/**
 * One AES-256-GCM key held on disk, and secrets from the environment. Development only: a cloud KMS
 * never releases key material, and platform secret managers replace the environment lookup.
 */
export interface LocalKmsOptions {
  /** 32 bytes; wins over `keyFile`. */
  key?: Uint8Array;
  /** Created with mode 0600 on first use when absent. */
  keyFile?: string;
  /**
   * Where the signing keys live, one PEM key and certificate per key, the first made on first use;
   * required to sign.
   */
  signingKeyDir?: string;
  secrets?: {
    /** Read as `OFRECORD_SECRET_<NAME>`, name upper-cased with non-alphanumerics as `_`. */
    env?: Record<string, string | undefined>;
    defaults?: Record<string, string>;
  };
}

const VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Secret names are lower-case words joined by hyphens, so the mapping to a variable name is one to one. */
const secretNamePattern = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function canonicalContext(context: Record<string, string> | undefined): Buffer | undefined {
  if (!context) return undefined;
  const keys = Object.keys(context).sort();
  if (keys.length === 0) return undefined;
  return Buffer.from(JSON.stringify(keys.map((k) => [k, context[k]])), "utf8");
}

function loadKey({ key, keyFile }: LocalKmsOptions): Buffer {
  if (key) {
    if (key.byteLength !== 32) throw new Error("The local key must be 32 bytes.");
    return Buffer.from(key);
  }
  if (!keyFile) throw new Error("The local key adapter needs a key or a key file.");
  const readKey = () => {
    const bytes = readFileSync(keyFile);
    if (bytes.byteLength !== 32) throw new Error(`${keyFile} does not hold a 32-byte key.`);
    return bytes;
  };
  try {
    return readKey();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fresh = randomBytes(32);
  mkdirSync(dirname(keyFile), { recursive: true });
  // Written whole under a name of its own and then linked into place, so no process reads a
  // partial key. A link, unlike a rename, never replaces a key another process placed first.
  const temp = `${keyFile}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(temp, fresh, { mode: 0o600, flag: "wx" });
    linkSync(temp, keyFile);
    return fresh;
  } catch (error) {
    // Another process placed its key between the read and the link; theirs wins.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return readKey();
  } finally {
    rmSync(temp, { force: true });
  }
}

export function localKms(
  options: LocalKmsOptions = {},
): KmsPort & { rotateSigningKey(): Promise<void> } {
  let material: Buffer | undefined;
  const key = () => {
    material ??= loadKey(options);
    return material;
  };
  const env = options.secrets?.env ?? {};
  const defaults = options.secrets?.defaults ?? {};
  const signing = () => {
    if (!options.signingKeyDir)
      throw new Error("The local key adapter needs a signing key folder.");
    return localSigningKeys(options.signingKeyDir);
  };

  return {
    async encrypt({ plaintext, context }) {
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_LENGTH });
      const aad = canonicalContext(context);
      if (aad) cipher.setAAD(aad);
      const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return new Uint8Array(Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), data]));
    },
    async decrypt({ ciphertext, context }) {
      const invalid = () =>
        new PortError("invalid_ciphertext", "The data could not be decrypted with that key.");
      const buffer = Buffer.from(ciphertext);
      if (buffer.byteLength < 1 + IV_LENGTH + TAG_LENGTH || buffer[0] !== VERSION) throw invalid();
      const iv = buffer.subarray(1, 1 + IV_LENGTH);
      const tag = buffer.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
      const data = buffer.subarray(1 + IV_LENGTH + TAG_LENGTH);
      try {
        const decipher = createDecipheriv("aes-256-gcm", key(), iv, { authTagLength: TAG_LENGTH });
        const aad = canonicalContext(context);
        if (aad) decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        return new Uint8Array(Buffer.concat([decipher.update(data), decipher.final()]));
      } catch {
        throw invalid();
      }
    },
    async getSecret(name) {
      if (!secretNamePattern.test(name)) {
        throw new PortError("unknown_secret", `No secret named ${name} is configured.`);
      }
      const fromEnv = env[`OFRECORD_SECRET_${name.toUpperCase().replaceAll("-", "_")}`];
      const value = fromEnv ? fromEnv : defaults[name];
      if (value === undefined || value === "") {
        throw new PortError("unknown_secret", `No secret named ${name} is configured.`);
      }
      return value;
    },
    signingKeys: async () => signing().list(),
    sign: async ({ keyId, data }) => signing().sign(keyId, data),
    rotateSigningKey: async () => signing().rotate(),
  };
}
