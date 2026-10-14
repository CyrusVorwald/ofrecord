import {
  type KmsPort,
  pem,
  type SigningKey,
  type Timestamp,
  type TimestampPort,
} from "@ofrecord/ports";
import { cmsSignature } from "./cms.ts";
import { sealPdf } from "./pdf-seal.ts";

/**
 * How a package is sealed with the deployment's signing key in use (docs/audit-package.md, The
 * seal): `manifest.sig` signs `manifest.json`, `signing-key.pem` is the key's public half, and the
 * PDF carries a PAdES seal. The key is read once per package, so every signature in it is one key's.
 * With a timestamp authority the profile names, `package.tsr` stamps the package hash and the PDF's
 * signature carries a stamp of its own (PAdES baseline B-T); with none, neither, and the package
 * says so.
 */
export interface PackageSealer {
  key: SigningKey;
  /** The public key, PEM, as `signing-key.pem` holds it. */
  publicKeyPem: string;
  /** Where the deployment publishes every key it has signed with. */
  keysAt: string | null;
  /** The authority's host, or null where the profile names none. */
  timestampAuthority: string | null;
  /** A timestamp of the package hash, or null with no authority. */
  stampPackage(packageHash: Uint8Array): Promise<Timestamp | null>;
  signManifest(bytes: Uint8Array): Promise<Uint8Array>;
  sealPdf(pdf: Uint8Array, title: string, at: Date): Promise<Uint8Array>;
}

export async function packageSealer(
  kms: Pick<KmsPort, "signingKeys" | "sign">,
  keysAt: string | null,
  timestamps: TimestampPort | null = null,
): Promise<PackageSealer> {
  const key = (await kms.signingKeys()).find((k) => k.retiredAt === null);
  if (!key) throw new Error("The deployment holds no signing key in use.");
  const sign = (data: Uint8Array) => kms.sign({ keyId: key.id, data });
  const stampSignature = timestamps
    ? async (digest: Uint8Array) => (await timestamps.timestamp(digest)).token
    : undefined;
  return {
    key,
    publicKeyPem: pem("PUBLIC KEY", key.publicKey),
    keysAt,
    timestampAuthority: timestamps?.authority ?? null,
    stampPackage: async (packageHash) => (timestamps ? timestamps.timestamp(packageHash) : null),
    signManifest: sign,
    sealPdf: (pdf, title, at) =>
      sealPdf({
        pdf,
        title,
        at,
        certificates: key.certificates,
        timestamped: stampSignature !== undefined,
        signDigest: (digest) =>
          cmsSignature({
            digest,
            certificates: key.certificates,
            sign,
            timestamp: stampSignature,
          }),
      }),
  };
}
