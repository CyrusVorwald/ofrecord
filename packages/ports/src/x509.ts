import { createHash, X509Certificate } from "node:crypto";
import {
  type DerElement,
  der,
  derBytes,
  derChildren,
  derContents,
  readDer,
  readOid,
} from "./der.ts";

/**
 * A signing key's certificate (RFC 5280): the self-signed one a key adapter issues for a key its
 * deployment gave no CA-issued certificate, and the parts of any certificate a CMS signature names.
 */

export const OID = {
  ecPublicKey: "1.2.840.10045.2.1",
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  sha256: "2.16.840.1.101.3.4.2.1",
  commonName: "2.5.4.3",
  organization: "2.5.4.10",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  subjectKeyIdentifier: "2.5.29.14",
  extendedKeyUsage: "2.5.29.37",
  crlDistributionPoints: "2.5.29.31",
  authorityInfoAccess: "1.3.6.1.5.5.7.1.1",
  ocspAccess: "1.3.6.1.5.5.7.48.1",
  timeStamping: "1.3.6.1.5.5.7.3.8",
  ocspSigning: "1.3.6.1.5.5.7.3.9",
} as const;

const ecdsaSha256 = () => der.sequence(der.oid(OID.ecdsaWithSha256));

/** A Name of one common name and one organization. */
const nameOf = (commonName: string, organization: string) =>
  der.sequence(
    der.set(der.sequence(der.oid(OID.commonName), der.utf8(commonName))),
    der.set(der.sequence(der.oid(OID.organization), der.utf8(organization))),
  );

/** RFC 5280's "no well-defined expiration date". */
const NO_EXPIRY = new Date(Date.UTC(9999, 11, 31, 23, 59, 59));

/** The subjectPublicKey bits of an SPKI, which the key identifier hashes (RFC 5280, 4.2.1.2). */
function publicKeyBits(spki: Uint8Array): Uint8Array {
  const [, bits] = derChildren(spki, readDer(spki));
  if (!bits) throw new RangeError("The public key is not an SPKI.");
  return spki.subarray(bits.contentStart + 1, bits.end);
}

/**
 * A self-signed X.509 v3 certificate for an ECDSA P-256 key, for signing documents only (key usage
 * digital signature and non-repudiation, not a CA), valid from `notBefore` with no expiry: a key is
 * retired by the deployment, not by a date. The serial is the first 16 bytes of the key's
 * fingerprint, so one key always gets the same serial. `sign` signs the certificate's body.
 */
export async function selfSignedCertificate(input: {
  spki: Uint8Array;
  commonName: string;
  organization: string;
  notBefore: Date;
  sign: (tbs: Uint8Array) => Promise<Uint8Array>;
}): Promise<Uint8Array> {
  const fingerprint = createHash("sha256").update(input.spki).digest();
  const serial = Uint8Array.from(fingerprint.subarray(0, 16));
  serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x01;
  const name = nameOf(input.commonName, input.organization);
  const extension = (oid: string, critical: boolean, value: Uint8Array) =>
    der.sequence(der.oid(oid), ...(critical ? [der.boolean(true)] : []), der.octets(value));
  const tbs = der.sequence(
    der.explicit(0, der.integer(2)),
    der.integer(serial),
    ecdsaSha256(),
    name,
    der.sequence(der.time(input.notBefore), der.time(NO_EXPIRY)),
    name,
    input.spki,
    der.explicit(
      3,
      der.sequence(
        extension(OID.basicConstraints, true, der.sequence()),
        // digitalSignature (0) and nonRepudiation (1): 0b11000000, six unused bits.
        extension(OID.keyUsage, true, der.bits(Uint8Array.of(0xc0), 6)),
        extension(
          OID.subjectKeyIdentifier,
          false,
          der.octets(createHash("sha1").update(publicKeyBits(input.spki)).digest()),
        ),
      ),
    ),
  );
  const signature = await input.sign(tbs);
  return der.sequence(tbs, ecdsaSha256(), der.bits(signature));
}

/** A certificate's body fields, past its [0] version (a v1 certificate has none), and the named ones. */
function bodyOf(certificate: Uint8Array) {
  const [tbs] = derChildren(certificate, readDer(certificate));
  if (!tbs) throw new RangeError("The certificate has no body.");
  const fields = derChildren(certificate, tbs);
  const [serial, , issuer, , subject, spki] = fields.slice(fields[0]?.tag === 0xa0 ? 1 : 0);
  if (!serial || !issuer || !subject || !spki)
    throw new RangeError("The certificate is incomplete.");
  return { fields, serial, issuer, subject, spki };
}

/** What a CMS signer names of its certificate: its issuer and serial, and its public key. */
export function certificateParts(certificate: Uint8Array): {
  issuer: Uint8Array;
  serial: Uint8Array;
  spki: Uint8Array;
} {
  const { issuer, serial, spki } = bodyOf(certificate);
  return {
    issuer: derBytes(certificate, issuer),
    serial: derBytes(certificate, serial),
    spki: derBytes(certificate, spki),
  };
}

/** A certificate as OfRecord checks one it was handed: Node's reading, and the extensions it needs. */
export interface CertificateInfo {
  der: Uint8Array;
  x509: X509Certificate;
  /** The issuer's and its own Name, DER, and its serial's INTEGER, DER, as a CMS signer names it. */
  issuer: Uint8Array;
  subject: Uint8Array;
  serial: Uint8Array;
  /** The subjectPublicKey bits, which an OCSP request hashes to name this certificate's key. */
  publicKeyBits: Uint8Array;
  /** Its extended key usages and whether that extension is critical; null without one. */
  extendedKeyUsage: { purposes: string[]; critical: boolean } | null;
  /** Where its issuer answers OCSP for it, and where its CRLs are, http addresses only. */
  ocsp: string[];
  crl: string[];
}

interface Extension {
  critical: boolean;
  value: Uint8Array;
}

/** The extensions of a certificate's body, by OID. */
function extensionsOf(bytes: Uint8Array, fields: DerElement[]): Map<string, Extension> {
  const out = new Map<string, Extension>();
  const wrapper = fields.find((f) => f.tag === 0xa3);
  if (!wrapper) return out;
  for (const ext of derChildren(bytes, readDer(bytes, wrapper.contentStart))) {
    const [id, second, third] = derChildren(bytes, ext);
    if (!id || !second) throw new RangeError("A certificate extension is incomplete.");
    const critical = second.tag === 0x01 && bytes[second.contentStart] !== 0;
    const octets = second.tag === 0x04 ? second : third;
    if (!octets) throw new RangeError("A certificate extension has no value.");
    out.set(readOid(bytes, id), { critical, value: derContents(bytes, octets) });
  }
  return out;
}

const httpOnly = (uris: string[]) => uris.filter((u) => /^https?:\/\//i.test(u));
const uriOf = (bytes: Uint8Array, e: DerElement) =>
  e.tag === 0x86 ? new TextDecoder().decode(derContents(bytes, e)) : null;

/** The OCSP responders an Authority Information Access extension names (RFC 5280, 4.2.2.1). */
function ocspOf(value: Uint8Array): string[] {
  return derChildren(value, readDer(value)).flatMap((description) => {
    const [method, location] = derChildren(value, description);
    if (!method || !location || readOid(value, method) !== OID.ocspAccess) return [];
    return [uriOf(value, location)].filter((u): u is string => u !== null);
  });
}

/** The full-name URIs of a CRL Distribution Points extension (RFC 5280, 4.2.1.13). */
function crlOf(value: Uint8Array): string[] {
  return derChildren(value, readDer(value)).flatMap((point) => {
    const name = derChildren(value, point).find((f) => f.tag === 0xa0);
    const full = name && derChildren(value, name).find((f) => f.tag === 0xa0);
    return full
      ? derChildren(value, full)
          .map((g) => uriOf(value, g))
          .filter((u): u is string => u !== null)
      : [];
  });
}

/** Reads a certificate it was handed; a RangeError when it is not one. */
export function readCertificate(certificate: Uint8Array): CertificateInfo {
  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(certificate);
  } catch {
    throw new RangeError("The certificate does not parse.");
  }
  const { fields, serial, issuer, subject, spki } = bodyOf(certificate);
  const extensions = extensionsOf(certificate, fields);
  const eku = extensions.get(OID.extendedKeyUsage);
  const aia = extensions.get(OID.authorityInfoAccess);
  const cdp = extensions.get(OID.crlDistributionPoints);
  const spkiBytes = derBytes(certificate, spki);
  return {
    der: certificate,
    x509,
    issuer: derBytes(certificate, issuer),
    subject: derBytes(certificate, subject),
    serial: derBytes(certificate, serial),
    publicKeyBits: publicKeyBits(spkiBytes),
    extendedKeyUsage: eku
      ? {
          critical: eku.critical,
          purposes: derChildren(eku.value, readDer(eku.value)).map((p) => readOid(eku.value, p)),
        }
      : null,
    ocsp: aia ? httpOnly(ocspOf(aia.value)) : [],
    crl: cdp ? httpOnly(crlOf(cdp.value)) : [],
  };
}

/** Whether `issuer` issued `certificate`: the names chain and its signature checks with that key. */
export const issuedBy = (certificate: CertificateInfo, issuer: CertificateInfo): boolean =>
  certificate.x509.checkIssued(issuer.x509) && certificate.x509.verify(issuer.x509.publicKey);

/** Whether `at` falls within the certificate's validity period. */
export const validAt = (certificate: CertificateInfo, at: Date): boolean =>
  certificate.x509.validFromDate.getTime() <= at.getTime() &&
  at.getTime() <= certificate.x509.validToDate.getTime();

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);
