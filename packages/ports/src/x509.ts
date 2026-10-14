import { createHash } from "node:crypto";
import { der, derBytes, derChildren, readDer } from "./der.ts";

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

/** What a CMS signer names of its certificate: its issuer and serial, and its public key. */
export function certificateParts(certificate: Uint8Array): {
  issuer: Uint8Array;
  serial: Uint8Array;
  spki: Uint8Array;
} {
  const [tbs] = derChildren(certificate, readDer(certificate));
  if (!tbs) throw new RangeError("The certificate has no body.");
  const fields = derChildren(certificate, tbs);
  // A v3 certificate starts with its [0] version; a v1 has none.
  const at = fields[0]?.tag === 0xa0 ? 1 : 0;
  const serial = fields[at];
  const issuer = fields[at + 2];
  const spki = fields[at + 5];
  if (!serial || !issuer || !spki) throw new RangeError("The certificate is incomplete.");
  return {
    issuer: derBytes(certificate, issuer),
    serial: derBytes(certificate, serial),
    spki: derBytes(certificate, spki),
  };
}
