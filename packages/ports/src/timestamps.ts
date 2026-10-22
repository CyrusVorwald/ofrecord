import {
  type DerElement,
  der,
  derBytes,
  derChildren,
  derContents,
  derTagged,
  readDer,
  readOid,
} from "./der.ts";
import { PortError } from "./errors.ts";
import type { ValidationData } from "./revocation.ts";
import { digestOf, hashWith, signatureValid } from "./signatures.ts";
import {
  type CertificateInfo,
  issuedBy,
  OID,
  readCertificate,
  sameBytes,
  validAt,
} from "./x509.ts";

/**
 * Trusted timestamps (RFC 3161): an authority the deployment profile names signs that a digest
 * existed at a time, which the Audit package's seal carries as PAdES baseline B-T and its
 * certificate prints (docs/audit-package.md, The seal). Absent from `Ports` where the profile names
 * no authority, which a boundary may choose.
 */
export interface TimestampPort {
  /** The authority as a person reads it, its host: "timestamp.digicert.com". */
  authority: string;
  /**
   * A timestamp of a SHA-256 digest: the authority's whole response (`.tsr`, which `openssl ts`
   * reads), its token (a CMS SignedData of TSTInfo), the time it states, and the certificates from
   * its signer to the profile's pinned authority certificate. The token is verified before it is
   * answered (`verifyTimestampToken`). Refuses with `invalid_input`, never sent, when the digest
   * is not SHA-256's length; `timeout` when the authority does not answer in time; and
   * `provider_error` when it is away, refuses, answers for another digest or request, or signs
   * with a certificate the profile does not trust.
   */
  timestamp(digest: Uint8Array): Promise<Timestamp>;
  /**
   * Long-term validation data for a certificate chain, its own certificate first (PAdES B-LT): the
   * chain, and for each certificate below the last a current OCSP response, or CRL, from its issuer
   * that says it is not revoked, each checked (`revocation.ts`). A self-signed certificate alone
   * needs none. Refuses with `provider_error` when a certificate is revoked, names no address, or
   * names one at a host the profile does not list.
   */
  validationData(chain: readonly Uint8Array[]): Promise<ValidationData>;
}

export interface Timestamp {
  response: Uint8Array;
  token: Uint8Array;
  at: Date;
  /** The signer's certificate first, then each issuer, through the pinned authority certificate. */
  chain: Uint8Array[];
}

export const TSA_OID = {
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  signatureTimeStampToken: "1.2.840.113549.1.9.16.2.14",
} as const;

const CMS_OID = {
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
} as const;

/** A TimeStampReq for a SHA-256 digest, asking for the authority's certificate in the token. */
export function timestampRequest(digest: Uint8Array, nonce: Uint8Array): Uint8Array {
  return der.sequence(
    der.integer(1),
    der.sequence(der.sequence(der.oid(OID.sha256)), der.octets(digest)),
    der.integer(nonce),
    der.boolean(true),
  );
}

const bad = (why: string) =>
  new PortError("provider_error", `The timestamp authority's answer ${why}.`);

/** A parse that throws on malformed DER answers the port's error, never a RangeError. */
function parsed<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof PortError) throw error;
    throw bad("does not parse");
  }
}

/** The time a GeneralizedTime states: `20261014170927Z`, with optional fractions. */
function generalizedTime(text: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(text);
  if (!m) throw bad("states no time");
  const [, y, mo, d, h, mi, s, f] = m;
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${f ?? ""}Z`);
}

interface TstInfo {
  digestAlgorithm: string;
  digest: Uint8Array;
  at: Date;
  nonce: Uint8Array | null;
}

/** TSTInfo (RFC 3161, 2.4.2): version 1, its policy, message imprint, serial, time, and nonce. */
function readTstInfo(info: Uint8Array): TstInfo {
  const fields = derChildren(info, derTagged(readDer(info), 0x30, "TSTInfo"));
  const [version, policy, imprint, serial, time] = fields;
  derTagged(version, 0x02, "TSTInfo version");
  derTagged(policy, 0x06, "TSTInfo policy");
  derTagged(serial, 0x02, "TSTInfo serial number");
  const [algorithm, hashed] = derChildren(info, derTagged(imprint, 0x30, "message imprint"));
  const nonce = fields.slice(5).find((f) => f.tag === 0x02);
  return {
    digestAlgorithm: readOid(
      info,
      derTagged(
        derChildren(info, derTagged(algorithm, 0x30, "imprint algorithm"))[0],
        0x06,
        "imprint algorithm",
      ),
    ),
    digest: derContents(info, derTagged(hashed, 0x04, "imprint digest")),
    at: generalizedTime(
      new TextDecoder().decode(derContents(info, derTagged(time, 0x18, "TSTInfo time"))),
    ),
    nonce: nonce ? derBytes(info, nonce) : null,
  };
}

interface SignerParts {
  /** IssuerAndSerialNumber's issuer and serial, DER. */
  issuer: Uint8Array;
  serial: Uint8Array;
  digestAlgorithm: DerElement;
  /** The signed attributes as signed: retagged as a SET (RFC 5652, 5.4). */
  signedAttributes: Uint8Array;
  signatureAlgorithm: DerElement;
  signature: Uint8Array;
}

interface SignedToken {
  certificates: Uint8Array[];
  eContentType: string;
  eContent: Uint8Array;
  signer: SignerParts;
  /** The bytes the elements above are read from. */
  bytes: Uint8Array;
}

/** One SignerInfo (RFC 5652, 5.3), named by issuer and serial as an authority names itself. */
function readSigner(bytes: Uint8Array, element: DerElement): SignerParts {
  const [, sid, digestAlgorithm, attrs, signatureAlgorithm, signature] = derChildren(
    bytes,
    derTagged(element, 0x30, "signer"),
  );
  const [issuer, serial] = derChildren(bytes, derTagged(sid, 0x30, "signer's certificate name"));
  const signed = derTagged(attrs, 0xa0, "signed attributes");
  return {
    issuer: derBytes(bytes, derTagged(issuer, 0x30, "signer's issuer")),
    serial: derBytes(bytes, derTagged(serial, 0x02, "signer's serial")),
    digestAlgorithm: derTagged(digestAlgorithm, 0x30, "signer's digest algorithm"),
    signedAttributes: Uint8Array.of(0x31, ...derBytes(bytes, signed).subarray(1)),
    signatureAlgorithm: derTagged(signatureAlgorithm, 0x30, "signature algorithm"),
    signature: derContents(bytes, derTagged(signature, 0x04, "signature")),
  };
}

/** A token's SignedData (RFC 5652, 5.1): its certificates, its content, and its one signer. */
function readSignedData(token: Uint8Array): SignedToken {
  const [type, wrapped] = derChildren(token, derTagged(readDer(token), 0x30, "token"));
  if (readOid(token, derTagged(type, 0x06, "token type")) !== CMS_OID.signedData)
    throw bad("is not a signed token");
  const signedData = readDer(token, derTagged(wrapped, 0xa0, "signed data").contentStart);
  const fields = derChildren(token, derTagged(signedData, 0x30, "signed data"));
  const [eType, eWrapped] = derChildren(token, derTagged(fields[2], 0x30, "content"));
  const eOctets = readDer(token, derTagged(eWrapped, 0xa0, "content").contentStart);
  const certificates = fields.find((f) => f.tag === 0xa0);
  const signers = derChildren(token, derTagged(fields.at(-1), 0x31, "signers"));
  if (signers.length !== 1) throw bad("is not signed by exactly one signer");
  return {
    certificates: certificates
      ? derChildren(token, certificates).map((c) => derBytes(token, c))
      : [],
    eContentType: readOid(token, derTagged(eType, 0x06, "content type")),
    eContent: derContents(token, derTagged(eOctets, 0x04, "content")),
    signer: readSigner(token, signers[0] as DerElement),
    bytes: token,
  };
}

/** Each signed attribute's values by type; a type listed twice is refused (RFC 5652, 5.3). */
function attributesOf(attrs: Uint8Array): Map<string, DerElement[]> {
  const out = new Map<string, DerElement[]>();
  for (const attr of derChildren(attrs, readDer(attrs))) {
    const [type, values] = derChildren(attrs, attr);
    const oid = readOid(attrs, derTagged(type, 0x06, "attribute type"));
    if (out.has(oid)) throw bad("names a signed attribute twice");
    out.set(oid, derChildren(attrs, derTagged(values, 0x31, "attribute values")));
  }
  return out;
}

const single = (attrs: Map<string, DerElement[]>, oid: string, what: string): DerElement => {
  const values = attrs.get(oid);
  if (values?.length !== 1 || !values[0]) throw bad(`has no single ${what}`);
  return values[0];
};

/**
 * Whether an ESSCertID or ESSCertIDv2 names `signer` (RFC 2634, 5.4; RFC 5035, 3): its hash of the
 * certificate, SHA-1 for version 1 and SHA-256 unless named for version 2, and the serial when given.
 */
function namesSigner(bytes: Uint8Array, value: DerElement, signer: CertificateInfo, v2: boolean) {
  const [certs] = derChildren(bytes, derTagged(value, 0x30, "signing certificate"));
  const [first] = derChildren(bytes, derTagged(certs, 0x30, "signing certificates"));
  const fields = derChildren(bytes, derTagged(first, 0x30, "signing certificate id"));
  const named = v2 && fields[0]?.tag === 0x30 ? fields.shift() : undefined;
  const algorithm = v2 ? (named ? digestOf(bytes, named) : "sha256") : "sha1";
  const hash = derContents(bytes, derTagged(fields[0], 0x04, "certificate hash"));
  if (!sameBytes(hash, hashWith(algorithm, signer.der))) return false;
  const issuerSerial = fields[1];
  if (!issuerSerial) return true;
  const serial = derChildren(bytes, issuerSerial)[1];
  return serial !== undefined && sameBytes(derBytes(bytes, serial), signer.serial);
}

/**
 * The signed attributes a token must carry (RFC 3161, 2.4.2; RFC 5652, 11; RFC 5816): its content
 * type, TSTInfo; the digest of its content; and the signing certificate, version 1 or 2, naming
 * the signer. Each present names the signer.
 */
function checkAttributes(signed: SignedToken, signer: CertificateInfo): void {
  const attrs = signed.signer.signedAttributes;
  const found = attributesOf(attrs);
  const type = single(found, CMS_OID.contentType, "content type");
  if (readOid(attrs, type) !== TSA_OID.tstInfo) throw bad("signs something other than a timestamp");
  const digestAlgorithm = digestOf(signed.bytes, signed.signer.digestAlgorithm);
  const digest = derContents(
    attrs,
    derTagged(single(found, CMS_OID.messageDigest, "digest"), 0x04, "digest"),
  );
  if (!sameBytes(digest, hashWith(digestAlgorithm, signed.eContent)))
    throw bad("signs other content than it carries");
  const v1 = found.get(CMS_OID.signingCertificate)?.[0];
  const v2 = found.get(CMS_OID.signingCertificateV2)?.[0];
  if (!v1 && !v2) throw bad("does not name its signing certificate");
  if (
    (v1 && !namesSigner(attrs, v1, signer, false)) ||
    (v2 && !namesSigner(attrs, v2, signer, true))
  )
    throw bad("names another signing certificate");
}

/** The certificate the SignerInfo names by issuer and serial, among the token's. */
function signerCertificate(signed: SignedToken, pool: CertificateInfo[]): CertificateInfo {
  const found = pool.find(
    (c) => sameBytes(c.issuer, signed.signer.issuer) && sameBytes(c.serial, signed.signer.serial),
  );
  if (!found) throw bad("does not carry its signer's certificate");
  return found;
}

/**
 * A timestamp signer's certificate: the extended key usage timeStamping alone, marked critical
 * (RFC 3161, 2.3), as `openssl ts -verify` also requires.
 */
function checkTimestampingUsage(signer: CertificateInfo): void {
  const usage = signer.extendedKeyUsage;
  if (!usage?.critical || usage.purposes.length !== 1 || usage.purposes[0] !== OID.timeStamping)
    throw bad("is signed by a certificate not issued for timestamps");
}

/**
 * The path from the signer to a pinned authority certificate: each certificate issued and signed by
 * the next, every issuer below the anchor a CA, and each valid at the time the token states.
 */
function pathTo(
  signer: CertificateInfo,
  pool: CertificateInfo[],
  anchors: CertificateInfo[],
  at: Date,
): CertificateInfo[] {
  const chain = [signer];
  for (let current = signer; chain.length <= 8; ) {
    if (!validAt(current, at)) throw bad("is signed by a certificate not valid at its time");
    if (anchors.some((a) => sameBytes(a.der, current.der))) return chain;
    const anchor = anchors.find((a) => a.x509.ca && issuedBy(current, a));
    if (anchor) return [...chain, anchor];
    const next = pool.find((c) => !chain.includes(c) && c.x509.ca && issuedBy(current, c));
    if (!next) break;
    chain.push(next);
    current = next;
  }
  throw bad("is signed by a certificate that does not chain to the authority the profile trusts");
}

/**
 * Verifies a timestamp token as pyHanko's `validate_tst_signed_data` does at issue time, before
 * OfRecord prints or stores its time: its TSTInfo is for `digest` (SHA-256) and carries `nonce`
 * (RFC 3161, 2.4.2: required when the request sent one); its one signer's signed attributes and
 * signature check; the signer's certificate is for timestamps; and it chains to one of `anchors`,
 * the authority certificates the profile pins. Answers the time and the chain.
 */
function verifyTimestampToken(
  token: Uint8Array,
  input: { digest: Uint8Array; nonce: Uint8Array; anchors: readonly Uint8Array[] },
): { at: Date; chain: Uint8Array[] } {
  const signed = parsed(() => readSignedData(token));
  if (signed.eContentType !== TSA_OID.tstInfo) throw bad("carries no TSTInfo");
  const info = parsed(() => readTstInfo(signed.eContent));
  if (info.digestAlgorithm !== OID.sha256 || !sameBytes(info.digest, input.digest))
    throw bad("is for another digest");
  if (!info.nonce || !sameBytes(info.nonce, der.integer(input.nonce)))
    throw bad("is for another request");
  const pool = parsed(() => signed.certificates.map(readCertificate));
  const anchors = parsed(() => input.anchors.map(readCertificate));
  const signer = signerCertificate(signed, pool);
  parsed(() => checkAttributes(signed, signer));
  const valid = parsed(() =>
    signatureValid({
      bytes: signed.bytes,
      algorithm: signed.signer.signatureAlgorithm,
      data: signed.signer.signedAttributes,
      signature: signed.signer.signature,
      key: signer.x509.publicKey,
      digestHint: digestOf(signed.bytes, signed.signer.digestAlgorithm),
    }),
  );
  if (!valid) throw bad("carries a signature that does not check");
  checkTimestampingUsage(signer);
  return { at: info.at, chain: pathTo(signer, pool, anchors, info.at).map((c) => c.der) };
}

/** The TSTInfo inside a token, unverified: its message imprint's digest, its time, and its nonce. */
export function tokenInfo(token: Uint8Array): {
  digest: Uint8Array;
  at: Date;
  nonce: Uint8Array | null;
} {
  const info = parsed(() => readTstInfo(readSignedData(token).eContent));
  return { digest: info.digest, at: info.at, nonce: info.nonce };
}

/** PKIFailureInfo's bits (RFC 3161, 2.4.2), in the words a log reads. */
const FAILURES = [
  "an algorithm it does not take",
  "",
  "a bad request",
  "",
  "",
  "a malformed request",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "no time source",
  "a policy it does not take",
  "an extension it does not take",
  "information it does not have",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "a failure of its own",
];

/** Why an authority refused: the failure bits it set, as words. */
function failureOf(bytes: Uint8Array, statusInfo: DerElement): string {
  const bits = derChildren(bytes, statusInfo).find((f) => f.tag === 0x03);
  if (!bits) return "";
  const set = derContents(bytes, bits).subarray(1);
  const named = FAILURES.filter((word, i) => word && ((set[i >> 3] ?? 0) >> (7 - (i & 7))) & 1);
  return named.length > 0 ? `: ${named.join(", ")}` : "";
}

/**
 * Reads a TimeStampResp: granted (status 0 alone, as pyHanko takes; `grantedWithMods` may change
 * what was asked), with a token for exactly `digest` and `nonce`, verified against `anchors`.
 */
export function readTimestampResponse(
  response: Uint8Array,
  input: { digest: Uint8Array; nonce: Uint8Array; anchors: readonly Uint8Array[] },
): Timestamp {
  const { status, token, refusal } = parsed(() => {
    const [statusInfo, tokenEl] = derChildren(
      response,
      derTagged(readDer(response), 0x30, "response"),
    );
    const info = derTagged(statusInfo, 0x30, "status");
    const code = derTagged(derChildren(response, info)[0], 0x02, "status code");
    return {
      status: derContents(response, code),
      token: tokenEl ? derBytes(response, tokenEl) : null,
      refusal: failureOf(response, info),
    };
  });
  if (status.byteLength !== 1 || status[0] !== 0 || !token)
    throw bad(`refuses the request${refusal}`);
  const verified = verifyTimestampToken(token, input);
  return { response, token, at: verified.at, chain: verified.chain };
}
