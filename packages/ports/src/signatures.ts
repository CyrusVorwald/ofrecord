import { constants, createHash, type KeyObject, verify } from "node:crypto";
import { type DerElement, derChildren, derContents, readDer, readOid } from "./der.ts";

/**
 * Checking a signature by its AlgorithmIdentifier (RFC 5754, RFC 4055, RFC 5758, RFC 8410), for
 * what OfRecord reads from outside: a timestamp token's signer and the OCSP responses and CRLs that
 * vouch for the authority's certificates. The algorithms an authority uses today: RSA with PKCS #1
 * v1.5 or PSS, ECDSA, and Ed25519, each with SHA-256, SHA-384, or SHA-512; SHA-1 is not taken.
 */

const DIGESTS: Record<string, string> = {
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};

const SIGNED_WITH: Record<string, { digest: string; kind: "rsa" | "ecdsa" }> = {
  "1.2.840.113549.1.1.11": { digest: "sha256", kind: "rsa" },
  "1.2.840.113549.1.1.12": { digest: "sha384", kind: "rsa" },
  "1.2.840.113549.1.1.13": { digest: "sha512", kind: "rsa" },
  "1.2.840.10045.4.3.2": { digest: "sha256", kind: "ecdsa" },
  "1.2.840.10045.4.3.3": { digest: "sha384", kind: "ecdsa" },
  "1.2.840.10045.4.3.4": { digest: "sha512", kind: "ecdsa" },
};

const RSA_ENCRYPTION = "1.2.840.113549.1.1.1";
const RSASSA_PSS = "1.2.840.113549.1.1.10";
const ED25519 = "1.3.101.112";
/** SHA-1, which ESSCertID (version 1) still names a certificate by; never a signature's digest. */
const SHA1 = "1.3.14.3.2.26";

/** The digest an AlgorithmIdentifier names, as `node:crypto` calls it; SHA-1 only where `sha1` is allowed. */
export function digestOf(bytes: Uint8Array, algorithm: DerElement, sha1 = false): string {
  const oid = readOid(bytes, readDer(bytes, algorithm.contentStart));
  if (sha1 && oid === SHA1) return "sha1";
  const name = DIGESTS[oid];
  if (!name) throw new RangeError(`The digest algorithm ${oid} is not one OfRecord checks.`);
  return name;
}

export const hashWith = (name: string, ...parts: Uint8Array[]): Uint8Array => {
  const h = createHash(name);
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};

/** RSASSA-PSS-params (RFC 4055, 3.1): the hash, the salt length; SHA-1's default is refused. */
function pssParams(bytes: Uint8Array, params: DerElement | undefined) {
  let digest: string | null = null;
  let saltLength = 20;
  for (const field of params ? derChildren(bytes, params) : []) {
    const inner = readDer(bytes, field.contentStart);
    if (field.tag === 0xa0) digest = digestOf(bytes, inner);
    if (field.tag === 0xa2)
      saltLength = Number.parseInt(Buffer.from(derContents(bytes, inner)).toString("hex"), 16);
  }
  if (!digest) throw new RangeError("The PSS signature names SHA-1, which OfRecord does not take.");
  return { digest, saltLength };
}

/**
 * Whether `signature` signs `data` under `key`, by the AlgorithmIdentifier `algorithm` (an element
 * of `bytes`). `digestHint` is the SignerInfo's digest algorithm, which plain `rsaEncryption`
 * leaves to it (RFC 5652, 5.4). Refuses an algorithm it does not know.
 */
export function signatureValid(input: {
  bytes: Uint8Array;
  algorithm: DerElement;
  data: Uint8Array;
  signature: Uint8Array;
  key: KeyObject;
  digestHint?: string;
}): boolean {
  const { bytes, algorithm, data, signature, key } = input;
  const [oidEl, params] = derChildren(bytes, algorithm);
  if (!oidEl) throw new RangeError("The signature names no algorithm.");
  const oid = readOid(bytes, oidEl);
  if (oid === ED25519) return verify(null, data, key, signature);
  if (oid === RSASSA_PSS) {
    const { digest, saltLength } = pssParams(bytes, params);
    return verify(
      digest,
      data,
      { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength },
      signature,
    );
  }
  if (oid === RSA_ENCRYPTION) {
    if (!input.digestHint) throw new RangeError("The RSA signature names no digest.");
    return verify(input.digestHint, data, { key, padding: constants.RSA_PKCS1_PADDING }, signature);
  }
  const known = SIGNED_WITH[oid];
  if (!known) throw new RangeError(`The signature algorithm ${oid} is not one OfRecord checks.`);
  return known.kind === "rsa"
    ? verify(known.digest, data, { key, padding: constants.RSA_PKCS1_PADDING }, signature)
    : verify(known.digest, data, { key, dsaEncoding: "der" }, signature);
}
