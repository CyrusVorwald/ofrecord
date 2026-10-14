import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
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
import { certificateParts, OID, selfSignedCertificate } from "../x509.ts";

const sha256 = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());

const generalized = (at: Date) => `${at.toISOString().slice(0, 19).replace(/[-:T]/g, "")}Z`;

/**
 * An RFC 3161 authority for tests (and the API's dev surface): answers a TimeStampReq's bytes with a
 * granted TimeStampResp whose token is a CMS SignedData of TSTInfo, signed by a key of its own with
 * a self-signed certificate, at the time `now` gives. `openssl ts -reply -text` reads it.
 */
export async function fakeTimestampAuthority(now: () => Date = () => new Date()) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const certificate = await selfSignedCertificate({
    spki,
    commonName: "OfRecord test timestamp authority",
    organization: "OfRecord tests",
    notBefore: new Date("2026-01-01T00:00:00Z"),
    sign: async (tbs) =>
      new Uint8Array(sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" })),
  });
  const { issuer, serial } = certificateParts(certificate);
  let serialNumber = 0;
  const respond = (request: Uint8Array): Uint8Array => {
    // TimeStampReq: version, messageImprint, then the nonce first among the optional fields.
    const fields = derChildren(request, readDer(request));
    const imprintField = fields[1];
    if (!imprintField) throw new Error("Not a TimeStampReq.");
    const imprint = derBytes(request, imprintField);
    const nonceField = fields.slice(2).find((f) => f.tag === 0x02);
    const nonce = nonceField ? derBytes(request, nonceField) : null;
    const time = new TextEncoder().encode(generalized(now()));
    const tstInfo = der.sequence(
      der.integer(1),
      der.oid("1.3.6.1.4.1.99999.1"),
      imprint,
      der.integer(++serialNumber),
      Uint8Array.of(0x18, time.byteLength, ...time),
      ...(nonce ? [nonce] : []),
    );
    const attribute = (oid: string, value: Uint8Array) =>
      der.sequence(der.oid(oid), der.set(value));
    const signedAttributes = der.set(
      attribute("1.2.840.113549.1.9.3", der.oid(TSA_OID.tstInfo)),
      attribute("1.2.840.113549.1.9.4", der.octets(sha256(tstInfo))),
      attribute(
        "1.2.840.113549.1.9.16.2.47",
        der.sequence(der.sequence(der.sequence(der.octets(sha256(certificate))))),
      ),
    );
    const signature = new Uint8Array(
      sign("sha256", signedAttributes, { key: privateKey, dsaEncoding: "der" }),
    );
    const signerInfo = der.sequence(
      der.integer(1),
      der.sequence(issuer, serial),
      der.sequence(der.oid(OID.sha256)),
      der.implicit(0, signedAttributes),
      der.sequence(der.oid(OID.ecdsaWithSha256)),
      der.octets(signature),
    );
    const token = der.sequence(
      der.oid("1.2.840.113549.1.7.2"),
      der.explicit(
        0,
        der.sequence(
          der.integer(3),
          der.set(der.sequence(der.oid(OID.sha256))),
          der.sequence(der.oid(TSA_OID.tstInfo), der.explicit(0, der.octets(tstInfo))),
          der.explicit(0, certificate),
          der.set(signerInfo),
        ),
      ),
    );
    return der.sequence(der.sequence(der.integer(0)), token);
  };
  return { respond, certificate };
}

/**
 * A timestamp port over the fake authority with no network between, for the service's tests. It
 * checks the digest's length as an adapter does before it calls.
 */
export async function memoryTimestamps(now?: () => Date): Promise<TimestampPort> {
  const authority = await fakeTimestampAuthority(now);
  return {
    authority: "timestamp.test",
    async timestamp(digest) {
      if (digest.byteLength !== 32)
        throw new PortError("provider_error", "A timestamp is of a SHA-256 digest.");
      const nonce = randomBytes(8);
      return readTimestampResponse(
        authority.respond(timestampRequest(digest, nonce)),
        digest,
        nonce,
      );
    },
  };
}

/** Behaviour every timestamp adapter must show. */
export function timestampsContract(name: string, make: () => Promise<TimestampPort>) {
  describe(`${name} timestamps contract`, () => {
    it("stamps the digest it was given, with a time and a token that names it", async () => {
      const port = await make();
      expect(port.authority).not.toBe("");
      const digest = sha256(randomBytes(32));
      const before = Date.now();
      const stamped = await port.timestamp(digest);
      expect(stamped.at.getTime()).toBeGreaterThan(before - 120_000);
      expect(Buffer.from(tokenInfo(stamped.token).digest).equals(Buffer.from(digest))).toBe(true);
      expect(stamped.response.byteLength).toBeGreaterThan(stamped.token.byteLength);
    });

    it("refuses a digest that is not SHA-256's length", async () => {
      const port = await make();
      await expect(port.timestamp(new Uint8Array(3))).rejects.toSatisfy((e) =>
        isPortError(e, "provider_error"),
      );
    });
  });
}
