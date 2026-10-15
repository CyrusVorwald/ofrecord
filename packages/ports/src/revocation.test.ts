import { describe, expect, it } from "vitest";
import { isPortError } from "./errors.ts";
import { checkCrl, checkOcspResponse, ocspRequest } from "./revocation.ts";
import { crl, issue, ocspResponse, testKey, timestampPki } from "./testing/pki.ts";
import { OID } from "./x509.ts";

const now = new Date();

/** The message a check refuses with, or "ok". */
function outcome(check: () => void): string {
  try {
    check();
    return "ok";
  } catch (error) {
    expect(isPortError(error, "provider_error")).toBe(true);
    return (error as Error).message;
  }
}

describe("OCSP responses (RFC 6960)", () => {
  const { root, ca, signer } = timestampPki();
  const ocsp = (response: Uint8Array, cert = signer, issuer = ca) =>
    outcome(() => checkOcspResponse(response, cert.der, issuer.der, now));

  it("asks for one certificate by its issuer's name and key hashes and its serial", () => {
    const request = Buffer.from(ocspRequest(signer.der, ca.der));
    expect(request.includes(Buffer.from(signer.serial))).toBe(true);
  });

  it("takes a good, current answer signed by the issuer or its delegated responder", () => {
    expect(ocsp(ocspResponse(signer, ca))).toBe("ok");
    const responder = issue({
      commonName: "OCSP responder",
      key: testKey(),
      issuer: ca,
      eku: [OID.ocspSigning],
    });
    expect(ocsp(ocspResponse(signer, ca, { responder }))).toBe("ok");
    expect(ocsp(ocspResponse(ca, root), ca, root)).toBe("ok");
  });

  it("refuses a revoked or unknown certificate, and an answer for another", () => {
    expect(ocsp(ocspResponse(signer, ca, { status: "revoked" }))).toMatch(/revoked/);
    expect(ocsp(ocspResponse(signer, ca, { status: "unknown" }))).toMatch(/does not know/);
    const other = issue({ commonName: "other", key: testKey(), issuer: ca });
    expect(ocsp(ocspResponse(other, ca))).toMatch(/another certificate/);
  });

  it("refuses a responder the issuer did not authorize, and an answer out of date", () => {
    const stranger = issue({ commonName: "stranger", key: testKey(), eku: [OID.ocspSigning] });
    expect(ocsp(ocspResponse(signer, ca, { responder: stranger }))).toMatch(/did not sign/);
    const notForOcsp = issue({ commonName: "no usage", key: testKey(), issuer: ca });
    expect(ocsp(ocspResponse(signer, ca, { responder: notForOcsp }))).toMatch(/did not sign/);
    expect(
      ocsp(
        ocspResponse(signer, ca, {
          thisUpdate: new Date(now.getTime() - 3 * 86_400_000),
          nextUpdate: new Date(now.getTime() - 86_400_000),
        }),
      ),
    ).toMatch(/out of date/);
  });

  it("answers garbage with the port's error", () => {
    expect(ocsp(Uint8Array.of(0x30, 0x03, 0x0a, 0x01, 0x01))).toMatch(/refused by the responder/);
    expect(ocsp(Uint8Array.of(1, 2, 3))).toMatch(/does not parse/);
  });
});

describe("CRLs (RFC 5280, 5)", () => {
  const { ca, signer } = timestampPki();
  const check = (list: Uint8Array) => outcome(() => checkCrl(list, signer.der, ca.der, now));

  it("takes a current CRL from the issuer that does not list the certificate", () => {
    const other = issue({ commonName: "other", key: testKey(), issuer: ca });
    expect(check(crl(ca))).toBe("ok");
    expect(check(crl(ca, [other]))).toBe("ok");
  });

  it("refuses one that lists it, one out of date, and another issuer's", () => {
    expect(check(crl(ca, [signer]))).toMatch(/revoked/);
    expect(
      check(
        crl(ca, [], {
          thisUpdate: new Date(now.getTime() - 3 * 86_400_000),
          nextUpdate: new Date(now.getTime() - 86_400_000),
        }),
      ),
    ).toMatch(/out of date/);
    const stranger = issue({ commonName: "stranger CA", key: testKey(), ca: true });
    expect(check(crl(stranger))).toMatch(/did not sign/);
  });
});
