import {
  type KmsPort,
  pem,
  type SigningKey,
  type Timestamp,
  type TimestampPort,
} from "@ofrecord/ports";
import { cmsSignature } from "./cms.ts";
import { appendDss, sealPdf } from "./pdf-seal.ts";

/**
 * How a package is sealed with the deployment's signing key in use (docs/audit-package.md, The
 * seal): `manifest.sig` signs `manifest.json`, `signing-key.pem` is the key's public half, and the
 * PDF carries a PAdES seal. The key is read once per package, so every signature in it is one key's.
 * With a timestamp authority the profile names, `package.tsr` stamps the package hash and the PDF's
 * signature carries a stamp of its own (PAdES baseline B-T), then a Document Security Store after it
 * holds both chains' certificates and the revocation answers that showed them good when sealed
 * (B-LT); with none, neither, and the package says so.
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
  return {
    key,
    publicKeyPem: pem("PUBLIC KEY", key.publicKey),
    keysAt,
    timestampAuthority: timestamps?.authority ?? null,
    stampPackage: async (packageHash) => (timestamps ? timestamps.timestamp(packageHash) : null),
    signManifest: sign,
    sealPdf: (pdf, title, at) =>
      timestamps
        ? sealLongTerm(pdf, title, at, key, sign, timestamps)
        : sealBasic(pdf, title, at, key, sign),
  };
}

type Sign = (data: Uint8Array) => Promise<Uint8Array>;

/** PAdES baseline B-B: the seal alone. */
const sealBasic = (pdf: Uint8Array, title: string, at: Date, key: SigningKey, sign: Sign) =>
  sealPdf({
    pdf,
    title,
    at,
    certificates: key.certificates,
    signDigest: (digest) => cmsSignature({ digest, certificates: key.certificates, sign }),
  });

/**
 * PAdES baseline B-LT: the seal with the authority's stamp of its signature (B-T), then the
 * validation data of the stamp's chain and the signing key's chain in a Document Security Store.
 */
async function sealLongTerm(
  pdf: Uint8Array,
  title: string,
  at: Date,
  key: SigningKey,
  sign: Sign,
  timestamps: TimestampPort,
): Promise<Uint8Array> {
  let stampChain: Uint8Array[] = [];
  const sealed = await sealPdf({
    pdf,
    title,
    at,
    certificates: key.certificates,
    timestamped: true,
    signDigest: (digest) =>
      cmsSignature({
        digest,
        certificates: key.certificates,
        sign,
        timestamp: async (signatureDigest) => {
          const stamp = await timestamps.timestamp(signatureDigest);
          stampChain = stamp.chain;
          return stamp.token;
        },
      }),
  });
  const [stamp, signer] = [
    await timestamps.validationData(stampChain),
    await timestamps.validationData(key.certificates),
  ];
  return appendDss(sealed, {
    certificates: [...signer.certificates, ...stamp.certificates],
    ocsps: [...signer.ocsps, ...stamp.ocsps],
    crls: [...signer.crls, ...stamp.crls],
  });
}
