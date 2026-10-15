import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isPortError } from "./errors.ts";
import { issue, testKey, timestampPki } from "./testing/pki.ts";
import {
  fakeTimestampAuthority,
  type Misbehaviour,
  memoryTimestamps,
  timestampsContract,
} from "./testing/timestamps.ts";
import { readTimestampResponse, timestampRequest, tokenInfo } from "./timestamps.ts";
import { OID } from "./x509.ts";

timestampsContract("memory", () => memoryTimestamps());

const digest = new Uint8Array(createHash("sha256").update("package.json").digest());

/** What reading one answer of an authority gives, or the message it refuses with. */
async function answerOf(
  options: Parameters<typeof fakeTimestampAuthority>[1] = {},
  read: { nonce?: Uint8Array; digest?: Uint8Array; anchors?: Uint8Array[] } = {},
) {
  const tsa = await fakeTimestampAuthority(() => new Date("2026-05-03T14:05:07Z"), options);
  const nonce = new Uint8Array(randomBytes(8));
  const response = tsa.respond(timestampRequest(digest, nonce));
  try {
    return readTimestampResponse(response, {
      digest: read.digest ?? digest,
      nonce: read.nonce ?? nonce,
      anchors: read.anchors ?? [tsa.root],
    });
  } catch (error) {
    expect(isPortError(error, "provider_error")).toBe(true);
    return (error as Error).message;
  }
}

const refusal = async (misbehave: Misbehaviour) => answerOf({ misbehave });

describe("timestamp responses", () => {
  it("reads the time a granted, verified response states, and the chain to the pinned root", async () => {
    const read = await answerOf();
    if (typeof read === "string") throw new Error(read);
    expect(read.at).toEqual(new Date("2026-05-03T14:05:07Z"));
    expect(read.chain).toHaveLength(3);
    expect(Buffer.from(tokenInfo(read.token).digest).equals(Buffer.from(digest))).toBe(true);
  });

  it("verifies an RSA signer as DigiCert's is", async () => {
    const read = await answerOf({ signerKind: "rsa" });
    expect(typeof read).not.toBe("string");
  });

  it("refuses an answer for another digest or another request", async () => {
    expect(await answerOf({}, { digest: new Uint8Array(32) })).toMatch(/another digest/);
    expect(await answerOf({}, { nonce: new Uint8Array(randomBytes(8)) })).toMatch(
      /another request/,
    );
  });

  it("refuses a token that leaves out the nonce the request sent (RFC 3161, 2.4.2)", async () => {
    expect(await refusal({ omitNonce: true })).toMatch(/another request/);
  });

  it("takes granted alone: grantedWithMods and a rejection are refused, naming why", async () => {
    expect(await refusal({ status: 1 })).toMatch(/refuses the request/);
    expect(await refusal({ status: 2 })).toMatch(/refuses the request/);
    const tsa = await fakeTimestampAuthority();
    // PKIStatusInfo { status 2, failInfo badAlg (bit 0) }.
    const refused = Uint8Array.of(0x30, 0x09, 0x30, 0x07, 0x02, 0x01, 0x02, 0x03, 0x02, 0x07, 0x80);
    expect(() =>
      readTimestampResponse(refused, { digest, nonce: randomBytes(8), anchors: [tsa.root] }),
    ).toThrow(/refuses the request: an algorithm it does not take/);
  });

  it("refuses a signature that does not check, or signed attributes for other content", async () => {
    expect(await refusal({ wrongKey: true })).toMatch(/signature that does not check/);
    expect(await refusal({ wrongDigest: true })).toMatch(/other content/);
  });

  it("refuses a token that does not name its signing certificate, or names another", async () => {
    expect(await refusal({ noCertificateId: true })).toMatch(/does not name its signing/);
    expect(await refusal({ wrongCertificateId: true })).toMatch(/another signing certificate/);
  });

  it("refuses a signer whose certificate is not for timestamps alone, critical (RFC 3161, 2.3)", async () => {
    expect(await answerOf({ signer: { eku: undefined } })).toMatch(/not issued for timestamps/);
    expect(await answerOf({ signer: { ekuCritical: false } })).toMatch(/not issued for timestamps/);
    expect(await answerOf({ signer: { eku: [OID.timeStamping, OID.ocspSigning] } })).toMatch(
      /not issued for timestamps/,
    );
  });

  it("refuses a chain that does not reach the pinned certificate", async () => {
    const elsewhere = timestampPki().root.der;
    expect(await answerOf({}, { anchors: [elsewhere] })).toMatch(/does not chain/);
  });

  it("takes the signer's own certificate or its CA pinned in place of the root", async () => {
    const tsa = await fakeTimestampAuthority();
    for (const anchor of [tsa.pki.signer.der, tsa.pki.ca.der]) {
      const nonce = randomBytes(8);
      const read = readTimestampResponse(tsa.respond(timestampRequest(digest, nonce)), {
        digest,
        nonce,
        anchors: [anchor],
      });
      expect(read.chain.at(-1)).toEqual(anchor);
    }
  });

  it("refuses a signer certificate not valid at the time the token states", async () => {
    expect(await refusal({ at: new Date("2040-01-01T00:00:00Z") })).toMatch(
      /not valid at its time/,
    );
  });

  it("refuses a CA that is not a CA between the signer and the root", async () => {
    const root = issue({ commonName: "root", key: testKey(), ca: true });
    const notCa = issue({ commonName: "not a CA", key: testKey(), issuer: root });
    expect(await answerOf({ signer: { issuer: notCa } }, { anchors: [root.der] })).toMatch(
      /does not chain/,
    );
  });

  it("answers malformed or truncated bytes with the port's error, never a RangeError", async () => {
    const tsa = await fakeTimestampAuthority();
    const nonce = randomBytes(8);
    const response = tsa.respond(timestampRequest(digest, nonce));
    for (const bytes of [
      response.subarray(0, response.byteLength - 40),
      Uint8Array.of(0x30, 0x05, 0x30, 0x09, 0x02, 0x01, 0x00),
      Uint8Array.of(0x1f, 0x01, 0x00),
      new Uint8Array(randomBytes(64)),
    ]) {
      let caught: unknown;
      try {
        readTimestampResponse(bytes, { digest, nonce, anchors: [tsa.root] });
      } catch (error) {
        caught = error;
      }
      expect(isPortError(caught, "provider_error")).toBe(true);
    }
  });
});
