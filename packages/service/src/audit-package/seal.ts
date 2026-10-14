import { type KmsPort, pem, type SigningKey } from "@ofrecord/ports";
import { cmsSignature } from "./cms.ts";
import { sealPdf } from "./pdf-seal.ts";

/**
 * How a package is sealed with the deployment's signing key in use (docs/audit-package.md, The
 * seal): `manifest.sig` signs `manifest.json`, `signing-key.pem` is the key's public half, and the
 * PDF carries a PAdES seal. The key is read once per package, so every signature in it is one key's.
 */
export interface PackageSealer {
  key: SigningKey;
  /** The public key, PEM, as `signing-key.pem` holds it. */
  publicKeyPem: string;
  /** Where the deployment publishes every key it has signed with. */
  keysAt: string | null;
  signManifest(bytes: Uint8Array): Promise<Uint8Array>;
  sealPdf(pdf: Uint8Array, title: string, at: Date): Promise<Uint8Array>;
}

export async function packageSealer(
  kms: Pick<KmsPort, "signingKeys" | "sign">,
  keysAt: string | null,
): Promise<PackageSealer> {
  const key = (await kms.signingKeys()).find((k) => k.retiredAt === null);
  if (!key) throw new Error("The deployment holds no signing key in use.");
  const sign = (data: Uint8Array) => kms.sign({ keyId: key.id, data });
  return {
    key,
    publicKeyPem: pem("PUBLIC KEY", key.publicKey),
    keysAt,
    signManifest: sign,
    sealPdf: (pdf, title, at) =>
      sealPdf({
        pdf,
        title,
        at,
        certificates: key.certificates,
        signDigest: (digest) => cmsSignature({ digest, certificates: key.certificates, sign }),
      }),
  };
}
