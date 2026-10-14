import { certificateParts, der, OID, TSA_OID } from "@ofrecord/ports";
import { sha256Bytes } from "../hash.ts";

/**
 * The CMS signature a PAdES baseline B-B seal carries (ETSI EN 319 142-1, 6.3; RFC 5652): a detached
 * SignedData over the PDF's signed byte ranges, signed by the deployment's key through the KMS port.
 * Its signed attributes are the content type, the message digest, and the signing certificate
 * (signing-certificate-v2, RFC 5035), and no signing time, which PAdES puts in the signature
 * dictionary's `M` instead.
 */
const CMS = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
} as const;

const attribute = (oid: string, value: Uint8Array) => der.sequence(der.oid(oid), der.set(value));
const sha256Algorithm = () => der.sequence(der.oid(OID.sha256));

/**
 * `digest` is the SHA-256 of what is signed; `certificates` the key's own first; `sign` signs the
 * DER of the signed attributes and answers a DER ECDSA signature.
 */
export async function cmsSignature(input: {
  digest: Uint8Array;
  certificates: readonly Uint8Array[];
  sign: (signedAttributes: Uint8Array) => Promise<Uint8Array>;
  /**
   * A trusted timestamp of the signature value (PAdES baseline B-T): its token goes in the unsigned
   * attribute signature-time-stamp-token (RFC 3161, appendix A). None makes B-B.
   */
  timestamp?: ((digest: Uint8Array) => Promise<Uint8Array>) | undefined;
}): Promise<Uint8Array> {
  const [own] = input.certificates;
  if (!own) throw new Error("A CMS signature needs the signer's certificate.");
  const { issuer, serial } = certificateParts(own);
  const signedAttributes = der.set(
    attribute(CMS.contentType, der.oid(CMS.data)),
    attribute(CMS.messageDigest, der.octets(input.digest)),
    // SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2 }; the hash algorithm is
    // SHA-256, its default, so it is left out.
    attribute(
      CMS.signingCertificateV2,
      der.sequence(der.sequence(der.sequence(der.octets(sha256Bytes(own))))),
    ),
  );
  const signature = await input.sign(signedAttributes);
  const token = input.timestamp ? await input.timestamp(sha256Bytes(signature)) : null;
  const unsigned = token
    ? [der.implicit(1, der.set(attribute(TSA_OID.signatureTimeStampToken, token)))]
    : [];
  const signerInfo = der.sequence(
    der.integer(1),
    der.sequence(issuer, serial),
    sha256Algorithm(),
    der.implicit(0, signedAttributes),
    der.sequence(der.oid(OID.ecdsaWithSha256)),
    der.octets(signature),
    ...unsigned,
  );
  const signedData = der.sequence(
    der.integer(1),
    der.set(sha256Algorithm()),
    der.sequence(der.oid(CMS.data)),
    der.explicit(0, ...input.certificates),
    der.set(signerInfo),
  );
  return der.sequence(der.oid(CMS.signedData), der.explicit(0, signedData));
}
