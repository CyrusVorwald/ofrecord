import { createHash } from "node:crypto";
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
import { signatureValid } from "./signatures.ts";
import {
  type CertificateInfo,
  issuedBy,
  OID,
  readCertificate,
  sameBytes,
  validAt,
} from "./x509.ts";

/**
 * Revocation data for long-term validation (PAdES baseline B-LT, ETSI EN 319 142-1, 5.4): the OCSP
 * response (RFC 6960) or CRL (RFC 5280, 5) that says a certificate was not revoked when it was
 * used, checked before it is embedded as pyHanko's certvalidator checks it
 * (`revinfo/validate_ocsp.py`: the certificate id matches, the responder is the issuer or a
 * certificate the issuer gave OCSP signing, the signature checks, the status is good, and it is
 * current; `revinfo/validate_crl.py` likewise for a CRL). Pure: the adapter fetches.
 */

/** What a sealed PDF's Document Security Store holds: certificates, OCSP responses, and CRLs, DER. */
export interface ValidationData {
  certificates: Uint8Array[];
  ocsps: Uint8Array[];
  crls: Uint8Array[];
}

const OCSP_BASIC = "1.3.6.1.5.5.7.48.1.1";
/** SHA-1, which an OCSP CertID names a certificate's issuer by (RFC 5019, 2.1.1), as responders expect. */
const SHA1_ALGORITHM = () => der.sequence(der.oid("1.3.14.3.2.26"), der.null());
/** How far a response's times may sit from this host's clock. */
const SKEW_MS = 5 * 60_000;

const sha1 = (b: Uint8Array) => new Uint8Array(createHash("sha1").update(b).digest());

const refused = (why: string) =>
  new PortError("provider_error", `The certificate's revocation check ${why}.`);

/** A parse that throws on malformed DER answers the port's error. */
function parsed<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof PortError) throw error;
    throw refused("answered something that does not parse");
  }
}

/** The CertID naming `certificate` by its issuer's name and key hashes and its serial. */
const certId = (certificate: CertificateInfo, issuer: CertificateInfo) =>
  der.sequence(
    SHA1_ALGORITHM(),
    der.octets(sha1(certificate.issuer)),
    der.octets(sha1(issuer.publicKeyBits)),
    certificate.serial,
  );

/** An OCSPRequest for one certificate (RFC 6960, 4.1.1), unsigned and without a nonce, as RFC 5019 asks. */
export function ocspRequest(certificate: Uint8Array, issuer: Uint8Array): Uint8Array {
  const cert = readCertificate(certificate);
  return der.sequence(
    der.sequence(der.sequence(der.sequence(certId(cert, readCertificate(issuer))))),
  );
}

const time = (bytes: Uint8Array, e: DerElement | undefined): Date => {
  const text = new TextDecoder().decode(derContents(bytes, derTagged(e, 0x18, "time")));
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(text);
  if (!m) throw new RangeError("A time does not parse.");
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ?? ""}Z`);
};

/** A response's times are current at `now`: issued by then, and not yet past its next update. */
function current(thisUpdate: Date, nextUpdate: Date | null, now: Date): boolean {
  if (thisUpdate.getTime() > now.getTime() + SKEW_MS) return false;
  return nextUpdate === null || nextUpdate.getTime() >= now.getTime() - SKEW_MS;
}

interface BasicResponse {
  bytes: Uint8Array;
  tbs: DerElement;
  responses: DerElement[];
  signatureAlgorithm: DerElement;
  signature: Uint8Array;
  certificates: CertificateInfo[];
}

/** OCSPResponse → BasicOCSPResponse (RFC 6960, 4.2.1), successful only. */
function readBasic(response: Uint8Array): BasicResponse {
  const [status, wrapped] = derChildren(response, derTagged(readDer(response), 0x30, "response"));
  const code = derContents(response, derTagged(status, 0x0a, "response status"));
  if (code.byteLength !== 1 || code[0] !== 0) throw refused("was refused by the responder");
  const [type, octets] = derChildren(
    response,
    readDer(response, derTagged(wrapped, 0xa0, "response bytes").contentStart),
  );
  if (readOid(response, derTagged(type, 0x06, "response type")) !== OCSP_BASIC)
    throw refused("answered a response it cannot read");
  const basic = derContents(response, derTagged(octets, 0x04, "basic response"));
  const [tbs, signatureAlgorithm, signature, certs] = derChildren(basic, readDer(basic));
  const data = derTagged(tbs, 0x30, "response data");
  // ResponseData: [0] version, then the responder ([1] or [2]), producedAt, and the responses.
  const responses = derChildren(basic, data).find((f) => f.tag === 0x30);
  return {
    bytes: basic,
    tbs: data,
    responses: derChildren(basic, derTagged(responses, 0x30, "responses")),
    signatureAlgorithm: derTagged(signatureAlgorithm, 0x30, "signature algorithm"),
    signature: derContents(basic, derTagged(signature, 0x03, "signature")).subarray(1),
    certificates: certs
      ? derChildren(basic, readDer(basic, certs.contentStart)).map((c) =>
          readCertificate(derBytes(basic, c)),
        )
      : [],
  };
}

/**
 * The responder that signed it: the issuer itself, or a certificate the issuer issued for OCSP
 * signing (RFC 6960, 4.2.2.2), valid now.
 */
function responderOf(basic: BasicResponse, issuer: CertificateInfo, now: Date): CertificateInfo[] {
  const delegated = basic.certificates.filter(
    (c) =>
      c.extendedKeyUsage?.purposes.includes(OID.ocspSigning) &&
      issuedBy(c, issuer) &&
      validAt(c, now),
  );
  return [issuer, ...delegated];
}

/**
 * Checks an OCSP response for `certificate` from `issuer` at `now`: successful, signed by the issuer
 * or its delegated responder, naming exactly that certificate, good, and current. Refuses with the
 * port's error otherwise, a revoked certificate included.
 */
export function checkOcspResponse(
  response: Uint8Array,
  certificate: Uint8Array,
  issuer: Uint8Array,
  now: Date,
): void {
  const cert = parsed(() => readCertificate(certificate));
  const iss = parsed(() => readCertificate(issuer));
  const basic = parsed(() => readBasic(response));
  const tbsBytes = derBytes(basic.bytes, basic.tbs);
  const signed = responderOf(basic, iss, now).some((r) =>
    parsed(() =>
      signatureValid({
        bytes: basic.bytes,
        algorithm: basic.signatureAlgorithm,
        data: tbsBytes,
        signature: basic.signature,
        key: r.x509.publicKey,
      }),
    ),
  );
  if (!signed) throw refused("answered a response its issuer did not sign");
  const wanted = certId(cert, iss);
  const single = basic.responses.find((r) => {
    const [id] = derChildren(basic.bytes, r);
    return id !== undefined && sameBytes(derBytes(basic.bytes, id), wanted);
  });
  if (!single) throw refused("answered for another certificate");
  parsed(() => checkSingle(basic.bytes, single, now));
}

/** SingleResponse (RFC 6960, 4.2.1): good, and current. */
function checkSingle(bytes: Uint8Array, single: DerElement, now: Date): void {
  const [, status, thisUpdate, ...rest] = derChildren(bytes, single);
  if (status?.tag === 0xa1) throw refused("says the certificate was revoked");
  if (status?.tag !== 0x80) throw refused("does not know the certificate");
  const next = rest.find((f) => f.tag === 0xa0);
  const nextUpdate = next ? time(bytes, readDer(bytes, next.contentStart)) : null;
  if (!current(time(bytes, thisUpdate), nextUpdate, now)) throw refused("answered out of date");
}

/**
 * Checks a CRL for `certificate` from `issuer` at `now` (RFC 5280, 6.3): signed by the issuer,
 * current, and not listing the certificate's serial.
 */
export function checkCrl(
  crl: Uint8Array,
  certificate: Uint8Array,
  issuer: Uint8Array,
  now: Date,
): void {
  const cert = parsed(() => readCertificate(certificate));
  const iss = parsed(() => readCertificate(issuer));
  const body = parsed(() => crlBody(crl, iss));
  if (!body) throw refused("answered a CRL its issuer did not sign");
  parsed(() => checkCrlBody(crl, body, cert, now));
}

/** The CRL's TBSCertList, when its signature checks with the issuer's key. */
function crlBody(crl: Uint8Array, issuer: CertificateInfo): DerElement | null {
  const [tbs, algorithm, signature] = derChildren(crl, derTagged(readDer(crl), 0x30, "CRL"));
  const body = derTagged(tbs, 0x30, "CRL body");
  const valid = signatureValid({
    bytes: crl,
    algorithm: derTagged(algorithm, 0x30, "CRL signature algorithm"),
    data: derBytes(crl, body),
    signature: derContents(crl, derTagged(signature, 0x03, "CRL signature")).subarray(1),
    key: issuer.x509.publicKey,
  });
  return valid ? body : null;
}

const isTime = (e: DerElement | undefined): e is DerElement => e?.tag === 0x17 || e?.tag === 0x18;

/** TBSCertList (RFC 5280, 5.1.2): the certificate's issuer, current, and not listing its serial. */
function checkCrlBody(crl: Uint8Array, body: DerElement, cert: CertificateInfo, now: Date) {
  const fields = derChildren(crl, body);
  const [, issuerName, thisUpdate, maybeNext, maybeList] = fields.slice(
    fields[0]?.tag === 0x02 ? 1 : 0,
  );
  if (!issuerName || !sameBytes(derBytes(crl, issuerName), cert.issuer))
    throw refused("answered another issuer's CRL");
  const nextUpdate = isTime(maybeNext) ? crlTime(crl, maybeNext) : null;
  if (!current(crlTime(crl, thisUpdate), nextUpdate, now)) throw refused("answered out of date");
  const list = isTime(maybeNext) ? maybeList : maybeNext;
  const entries = list?.tag === 0x30 ? derChildren(crl, list) : [];
  const listed = entries.some((entry) => {
    const [serial] = derChildren(crl, entry);
    return serial !== undefined && sameBytes(derBytes(crl, serial), cert.serial);
  });
  if (listed) throw refused("says the certificate was revoked");
}

/** A CRL's time, UTCTime or GeneralizedTime. */
function crlTime(bytes: Uint8Array, e: DerElement | undefined): Date {
  if (e?.tag === 0x18) return time(bytes, e);
  const text = new TextDecoder().decode(derContents(bytes, derTagged(e, 0x17, "time")));
  const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (!m) throw new RangeError("A time does not parse.");
  const year = Number(m[1]) >= 50 ? `19${m[1]}` : `20${m[1]}`;
  return new Date(`${year}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
}
