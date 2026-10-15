import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { der, tlv } from "../der.ts";
import { OID, readCertificate } from "../x509.ts";

/**
 * A small public key infrastructure for tests: a root authority and the certificates it issues,
 * shaped as a real timestamp authority's are (DigiCert's: a root, a timestamping CA, and a
 * responder whose extended key usage is timeStamping alone, critical, with OCSP and CRL addresses).
 */

export interface TestKey {
  privateKey: KeyObject;
  publicKey: KeyObject;
  spki: Uint8Array;
  kind: "ec" | "rsa";
}

export function testKey(kind: "ec" | "rsa" = "ec"): TestKey {
  const pair =
    kind === "ec"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    ...pair,
    spki: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" })),
    kind,
  };
}

/** The AlgorithmIdentifier a key signs with: ECDSA or RSA, with SHA-256. */
export const algorithmOf = (key: TestKey): Uint8Array =>
  key.kind === "ec"
    ? der.sequence(der.oid(OID.ecdsaWithSha256))
    : der.sequence(der.oid("1.2.840.113549.1.1.11"), der.null());

export const signWith = (key: TestKey, data: Uint8Array): Uint8Array =>
  new Uint8Array(sign("sha256", data, { key: key.privateKey, dsaEncoding: "der" }));

const nameOf = (commonName: string) =>
  der.sequence(
    der.set(der.sequence(der.oid(OID.organization), der.utf8("OfRecord tests"))),
    der.set(der.sequence(der.oid(OID.commonName), der.utf8(commonName))),
  );

const extension = (oid: string, critical: boolean, value: Uint8Array) =>
  der.sequence(der.oid(oid), ...(critical ? [der.boolean(true)] : []), der.octets(value));

const uri = (address: string) => new Uint8Array([0x86, address.length, ...Buffer.from(address)]);

export interface IssueOptions {
  commonName: string;
  key: TestKey;
  /** The issuer; none makes it self-signed. */
  issuer?: TestCertificate;
  ca?: boolean;
  /** Extended key usages, critical unless `ekuCritical` is false. */
  eku?: string[] | undefined;
  ekuCritical?: boolean;
  ocsp?: string | undefined;
  crl?: string | undefined;
  notBefore?: Date;
  notAfter?: Date;
  serial?: number;
}

export interface TestCertificate {
  der: Uint8Array;
  name: Uint8Array;
  key: TestKey;
  serial: Uint8Array;
}

let serials = 0x1000;

/** A certificate for `key`, issued by `issuer` or by itself, with the extensions asked for. */
export function issue(options: IssueOptions): TestCertificate {
  const name = nameOf(options.commonName);
  const signer = options.issuer?.key ?? options.key;
  const serial = der.integer(options.serial ?? ++serials);
  const extensions = [
    extension(OID.basicConstraints, true, der.sequence(...(options.ca ? [der.boolean(true)] : []))),
    extension(
      OID.keyUsage,
      true,
      options.ca ? der.bits(Uint8Array.of(0x06), 1) : der.bits(Uint8Array.of(0xc0), 6),
    ),
    ...(options.eku
      ? [
          extension(
            OID.extendedKeyUsage,
            options.ekuCritical ?? true,
            der.sequence(...options.eku.map((p) => der.oid(p))),
          ),
        ]
      : []),
    ...(options.ocsp
      ? [
          extension(
            OID.authorityInfoAccess,
            false,
            der.sequence(der.sequence(der.oid(OID.ocspAccess), uri(options.ocsp))),
          ),
        ]
      : []),
    ...(options.crl
      ? [
          extension(
            OID.crlDistributionPoints,
            false,
            der.sequence(der.sequence(der.explicit(0, der.explicit(0, uri(options.crl))))),
          ),
        ]
      : []),
  ];
  const tbs = der.sequence(
    der.explicit(0, der.integer(2)),
    serial,
    algorithmOf(signer),
    options.issuer?.name ?? name,
    der.sequence(
      der.time(options.notBefore ?? new Date("2026-01-01T00:00:00Z")),
      der.time(options.notAfter ?? new Date("2036-01-01T00:00:00Z")),
    ),
    name,
    options.key.spki,
    der.explicit(3, der.sequence(...extensions)),
  );
  return {
    der: der.sequence(tbs, algorithmOf(signer), der.bits(signWith(signer, tbs))),
    name,
    key: options.key,
    serial,
  };
}

export const sha256 = (b: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(b).digest());

/** A root, a timestamping CA under it, and a timestamp signer under that, as DigiCert's chain is. */
export function timestampPki(
  options: { signer?: Partial<IssueOptions>; signerKind?: "ec" | "rsa" } = {},
) {
  const root = issue({ commonName: "OfRecord test root", key: testKey(), ca: true });
  const ca = issue({
    commonName: "OfRecord test timestamping CA",
    key: testKey(),
    issuer: root,
    ca: true,
    eku: [OID.timeStamping],
    ekuCritical: false,
    ocsp: "http://ocsp.timestamp.test/",
    crl: "http://crl.timestamp.test/root.crl",
  });
  const signer = issue({
    commonName: "OfRecord test timestamp signer",
    key: testKey(options.signerKind),
    issuer: ca,
    eku: [OID.timeStamping],
    ocsp: "http://ocsp.timestamp.test/",
    crl: "http://crl.timestamp.test/ca.crl",
    ...options.signer,
  });
  return { root, ca, signer };
}

const generalizedTime = (at: Date) => {
  const text = `${at.toISOString().slice(0, 19).replace(/[-:T]/g, "")}Z`;
  return Uint8Array.of(0x18, text.length, ...Buffer.from(text));
};

const sha1 = (b: Uint8Array): Uint8Array => new Uint8Array(createHash("sha1").update(b).digest());

export interface OcspOptions {
  status?: "good" | "revoked" | "unknown";
  /** A delegated responder the issuer gave OCSP signing; the issuer signs when none. */
  responder?: TestCertificate;
  thisUpdate?: Date;
  nextUpdate?: Date;
}

/**
 * An OCSP response (RFC 6960) for `certificate`, as its issuer's responder answers: successful,
 * signed by the issuer or a delegated responder whose certificate it carries.
 */
export function ocspResponse(
  certificate: TestCertificate,
  issuer: TestCertificate,
  options: OcspOptions = {},
): Uint8Array {
  const read = readCertificate(certificate.der);
  const id = der.sequence(
    der.sequence(der.oid("1.3.14.3.2.26"), der.null()),
    der.octets(sha1(read.issuer)),
    der.octets(sha1(readCertificate(issuer.der).publicKeyBits)),
    certificate.serial,
  );
  const thisUpdate = options.thisUpdate ?? new Date(Date.now() - 60_000);
  const status = options.status ?? "good";
  const certStatus =
    status === "good"
      ? Uint8Array.of(0x80, 0x00)
      : status === "unknown"
        ? Uint8Array.of(0x82, 0x00)
        : tlv(0xa1, generalizedTime(new Date("2026-02-01T00:00:00Z")));
  const responder = options.responder ?? issuer;
  const data = der.sequence(
    tlv(0xa1, responder.name),
    generalizedTime(thisUpdate),
    der.sequence(
      der.sequence(
        id,
        certStatus,
        generalizedTime(thisUpdate),
        der.explicit(0, generalizedTime(options.nextUpdate ?? new Date(Date.now() + 86_400_000))),
      ),
    ),
  );
  const basic = der.sequence(
    data,
    algorithmOf(responder.key),
    der.bits(signWith(responder.key, data)),
    ...(options.responder ? [der.explicit(0, der.sequence(options.responder.der))] : []),
  );
  return der.sequence(
    tlv(0x0a, Uint8Array.of(0)),
    der.explicit(0, der.sequence(der.oid("1.3.6.1.5.5.7.48.1.1"), der.octets(basic))),
  );
}

/** A CRL (RFC 5280, 5) from `issuer`, listing `revoked` by serial. */
export function crl(
  issuer: TestCertificate,
  revoked: TestCertificate[] = [],
  at: { thisUpdate?: Date; nextUpdate?: Date } = {},
): Uint8Array {
  const tbs = der.sequence(
    der.integer(1),
    algorithmOf(issuer.key),
    issuer.name,
    der.time(at.thisUpdate ?? new Date(Date.now() - 60_000)),
    der.time(at.nextUpdate ?? new Date(Date.now() + 86_400_000)),
    ...(revoked.length > 0
      ? [
          der.sequence(
            ...revoked.map((c) =>
              der.sequence(c.serial, der.time(new Date("2026-02-01T00:00:00Z"))),
            ),
          ),
        ]
      : []),
  );
  return der.sequence(tbs, algorithmOf(issuer.key), der.bits(signWith(issuer.key, tbs)));
}
