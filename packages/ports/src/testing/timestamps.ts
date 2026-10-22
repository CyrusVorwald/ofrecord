import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { der, derBytes, derChildren, readDer } from "../der.ts";
import { isPortError, PortError } from "../errors.ts";
import {
  readTimestampResponse,
  type TimestampPort,
  TSA_OID,
  timestampRequest,
  tokenInfo,
} from "../timestamps.ts";
import { OID } from "../x509.ts";
import {
  algorithmOf,
  type IssueOptions,
  ocspResponse,
  signWith,
  testKey,
  timestampPki,
} from "./pki.ts";

const sha256 = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const sha1 = (b: Uint8Array) => new Uint8Array(createHash("sha1").update(b).digest());

const generalized = (at: Date) => `${at.toISOString().slice(0, 19).replace(/[-:T]/g, "")}Z`;

const attribute = (oid: string, value: Uint8Array) => der.sequence(der.oid(oid), der.set(value));

/** The signed attributes a token carries: its content type, its digest, and its certificate's ids. */
function signedAttributesOf(tstInfo: Uint8Array, named: Uint8Array, bad: Misbehaviour) {
  const ids = bad.noCertificateId
    ? []
    : [
        attribute(
          "1.2.840.113549.1.9.16.2.12",
          der.sequence(der.sequence(der.sequence(der.octets(sha1(named))))),
        ),
        attribute(
          "1.2.840.113549.1.9.16.2.47",
          der.sequence(der.sequence(der.sequence(der.octets(sha256(named))))),
        ),
      ];
  return der.set(
    attribute("1.2.840.113549.1.9.3", der.oid(TSA_OID.tstInfo)),
    attribute(
      "1.2.840.113549.1.9.4",
      der.octets(sha256(bad.wrongDigest ? Uint8Array.of(1) : tstInfo)),
    ),
    ...ids,
  );
}

/** Ways a test authority answers wrongly, each a check `verifyTimestampToken` must make. */
export interface Misbehaviour {
  /** Leaves the nonce out of TSTInfo. */
  omitNonce?: boolean;
  /** The PKIStatus it answers: 1 is grantedWithMods, 2 rejection. */
  status?: number;
  /** Signs with a key other than its certificate's. */
  wrongKey?: boolean;
  /** Names another certificate in signingCertificateV2. */
  wrongCertificateId?: boolean;
  /** Signs a message digest of other content. */
  wrongDigest?: boolean;
  /** Leaves out the signing certificate attributes. */
  noCertificateId?: boolean;
  /** States a time outside its certificate's validity. */
  at?: Date;
}

/**
 * An RFC 3161 authority for tests (and the API's dev surface): answers a TimeStampReq's bytes with a
 * granted TimeStampResp whose token is a CMS SignedData of TSTInfo, signed by a timestamp signer
 * under a CA under a root, as DigiCert's are, carrying the signer's and the CA's certificates, at
 * the time `now` gives. `openssl ts -verify -CAfile root.pem` checks it. `root` is the certificate a
 * profile pins.
 */
export async function fakeTimestampAuthority(
  now: () => Date = () => new Date(),
  options: {
    signer?: Partial<IssueOptions>;
    signerKind?: "ec" | "rsa";
    misbehave?: Misbehaviour;
  } = {},
) {
  const pki = timestampPki(options);
  const bad = options.misbehave ?? {};
  const issuer = options.signer?.issuer ?? pki.ca;
  let serialNumber = 0;
  const respond = (request: Uint8Array): Uint8Array => {
    // TimeStampReq: version, messageImprint, then the nonce first among the optional fields.
    const fields = derChildren(request, readDer(request));
    const imprintField = fields[1];
    if (!imprintField) throw new Error("Not a TimeStampReq.");
    const imprint = derBytes(request, imprintField);
    const nonceField = fields.slice(2).find((f) => f.tag === 0x02);
    const nonce = nonceField && !bad.omitNonce ? derBytes(request, nonceField) : null;
    const time = new TextEncoder().encode(generalized(bad.at ?? now()));
    const tstInfo = der.sequence(
      der.integer(1),
      der.oid("1.3.6.1.4.1.99999.1"),
      imprint,
      der.integer(++serialNumber),
      Uint8Array.of(0x18, time.byteLength, ...time),
      ...(nonce ? [nonce] : []),
    );
    const named = bad.wrongCertificateId ? issuer.der : pki.signer.der;
    const signedAttributes = signedAttributesOf(tstInfo, named, bad);
    const signingKey = bad.wrongKey ? testKey(pki.signer.key.kind) : pki.signer.key;
    const signerInfo = der.sequence(
      der.integer(1),
      der.sequence(issuer.name, pki.signer.serial),
      der.sequence(der.oid(OID.sha256)),
      der.implicit(0, signedAttributes),
      algorithmOf(pki.signer.key),
      der.octets(signWith(signingKey, signedAttributes)),
    );
    const token = der.sequence(
      der.oid("1.2.840.113549.1.7.2"),
      der.explicit(
        0,
        der.sequence(
          der.integer(3),
          der.set(der.sequence(der.oid(OID.sha256))),
          der.sequence(der.oid(TSA_OID.tstInfo), der.explicit(0, der.octets(tstInfo))),
          der.implicit(0, der.sequence(pki.signer.der, issuer.der)),
          der.set(signerInfo),
        ),
      ),
    );
    return der.sequence(der.sequence(der.integer(bad.status ?? 0)), token);
  };
  return { respond, certificate: pki.signer.der, root: pki.root.der, pki };
}

/**
 * A timestamp port over the fake authority with no network between, for the service's tests. It
 * checks the digest's length as an adapter does before it calls, and verifies as one does.
 */
export async function memoryTimestamps(now?: () => Date): Promise<TimestampPort> {
  const authority = await fakeTimestampAuthority(now);
  return {
    authority: "timestamp.test",
    async timestamp(digest) {
      if (digest.byteLength !== 32)
        throw new PortError("invalid_input", "A timestamp is of a SHA-256 digest.");
      const nonce = randomBytes(8);
      return readTimestampResponse(authority.respond(timestampRequest(digest, nonce)), {
        digest,
        nonce,
        anchors: [authority.root],
      });
    },
    async validationData(chain) {
      const known = [authority.pki.root, authority.pki.ca, authority.pki.signer];
      const named = (bytes: Uint8Array | undefined) =>
        known.find((c) => bytes !== undefined && Buffer.from(c.der).equals(bytes));
      const ocsps: Uint8Array[] = [];
      for (let i = 0; i + 1 < chain.length; i++) {
        const [cert, issuer] = [named(chain[i]), named(chain[i + 1])];
        if (!cert || !issuer)
          throw new PortError("provider_error", "The test authority knows only its own chain.");
        ocsps.push(ocspResponse(cert, issuer));
      }
      return { certificates: [...chain], ocsps, crls: [] };
    },
  };
}

/** Behaviour every timestamp adapter must show. */
export function timestampsContract(name: string, make: () => Promise<TimestampPort>) {
  describe(`${name} timestamps contract`, () => {
    it("stamps the digest it was given, with a time, a token that names it, and its chain", async () => {
      const port = await make();
      expect(port.authority).not.toBe("");
      const digest = sha256(randomBytes(32));
      const before = Date.now();
      const stamped = await port.timestamp(digest);
      expect(stamped.at.getTime()).toBeGreaterThan(before - 120_000);
      expect(Buffer.from(tokenInfo(stamped.token).digest).equals(Buffer.from(digest))).toBe(true);
      expect(stamped.response.byteLength).toBeGreaterThan(stamped.token.byteLength);
      expect(stamped.chain.length).toBeGreaterThan(0);
    });

    it("answers the chain's validation data: an OCSP response for each certificate below the anchor", async () => {
      const port = await make();
      const stamped = await port.timestamp(sha256(randomBytes(32)));
      const data = await port.validationData(stamped.chain);
      expect(data.certificates).toEqual(stamped.chain);
      expect(data.ocsps.length + data.crls.length).toBe(stamped.chain.length - 1);
      const alone = await port.validationData(stamped.chain.slice(-1));
      expect(alone).toEqual({ certificates: stamped.chain.slice(-1), ocsps: [], crls: [] });
    });

    it("refuses a digest that is not SHA-256's length with invalid_input, never sent", async () => {
      const port = await make();
      await expect(port.timestamp(new Uint8Array(3))).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    });
  });
}
