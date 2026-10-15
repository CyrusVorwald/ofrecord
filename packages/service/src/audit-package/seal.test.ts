import { createPublicKey, verify, X509Certificate } from "node:crypto";
import { der, derChildren, readDer, TSA_OID, tokenInfo } from "@ofrecord/ports";
import { memoryTimestamps, minimalPdf, minimalPdfLines, pdfTextOf } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { sha256Bytes, sha256Hex } from "../hash.ts";
import { memoryKms } from "../testing/ports.ts";
import { srgbProfile } from "./icc.ts";
import { packageSealer } from "./seal.ts";

const at = new Date("2026-05-03T14:05:07Z");
const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1");

/** The seal's byte ranges and CMS, as a PDF reader finds them. */
function sealOf(pdf: Uint8Array) {
  const text = latin1(pdf);
  const range = /\/ByteRange \[(\d+) (\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(text);
  if (!range) throw new Error("No seal.");
  const [a, b, c, d] = range.slice(1).map(Number) as [number, number, number, number];
  const hex = text.slice(b + 1, c - 1);
  const padded = new Uint8Array(Buffer.from(hex, "hex"));
  const cms = padded.subarray(0, readDer(padded).end);
  return { ranges: [a, b, c, d], cms, signed: [pdf.subarray(a, b), pdf.subarray(c, c + d)] };
}

/** The signed attributes, digest attribute, signature, and certificate of a CMS SignedData. */
function cmsParts(cms: Uint8Array) {
  const [, content] = derChildren(cms, readDer(cms));
  const signedData = readDer(cms, (content as { contentStart: number }).contentStart);
  const fields = derChildren(cms, signedData);
  const certs = fields.find((f) => f.tag === 0xa0);
  const signerInfos = fields[fields.length - 1];
  if (!certs || !signerInfos) throw new Error("Not a SignedData.");
  const [certificate] = derChildren(cms, certs);
  const [signer] = derChildren(cms, signerInfos);
  const signerFields = derChildren(cms, signer as never);
  const attrs = signerFields.find((f) => f.tag === 0xa0);
  const signature = signerFields[signerFields.length - 1];
  if (!attrs || !signature || !certificate) throw new Error("Not a signer.");
  // Signed attributes are signed as a SET: the same contents under the SET tag.
  const signedAttributes = Uint8Array.from(cms.subarray(attrs.start, attrs.end));
  signedAttributes[0] = 0x31;
  return {
    certificate: cms.subarray(certificate.start, certificate.end),
    signedAttributes,
    signature: cms.subarray(signature.contentStart, signature.end),
  };
}

describe("the package seal", () => {
  it("signs the manifest with the key in use, which its public key and fingerprint name", async () => {
    const kms = memoryKms();
    const sealer = await packageSealer(kms, "https://ofrecord.example/verify/keys");
    const manifest = new TextEncoder().encode('{"package_hash":"abc"}\n');
    const signature = await sealer.signManifest(manifest);
    const key = createPublicKey(sealer.publicKeyPem);
    expect(verify("sha256", manifest, { key, dsaEncoding: "der" }, signature)).toBe(true);
    const der = key.export({ type: "spki", format: "der" });
    expect(sha256Hex(der)).toBe(sealer.key.id);
    expect(sealer.publicKeyPem.startsWith("-----BEGIN PUBLIC KEY-----\n")).toBe(true);
  });

  it("seals the PDF as PDF/A-2b with a PAdES signature over every byte but its own", async () => {
    const kms = memoryKms();
    const sealer = await packageSealer(kms, null);
    const original = minimalPdf([["Case 12", "Package hash abc"], ["Integrity"]]);
    const sealed = (await sealer.sealPdf(original, "Audit package, Case 12 · Vendor ü", at)).pdf;

    // An incremental update: the original bytes untouched, then the update.
    expect(Buffer.from(sealed.subarray(0, original.byteLength)).equals(Buffer.from(original))).toBe(
      true,
    );
    expect(minimalPdfLines(sealed)).toEqual(minimalPdfLines(original));
    expect(await pdfTextOf(sealed)).toEqual(await pdfTextOf(original));

    const text = latin1(sealed);
    const update = text.slice(original.byteLength);
    expect(update).toMatch(/<pdfaid:part>2<\/pdfaid:part>/);
    expect(update).toMatch(/<pdfaid:conformance>B<\/pdfaid:conformance>/);
    expect(Buffer.from(update, "latin1").toString("utf8")).toContain(
      "Audit package, Case 12 · Vendor ü",
    );
    expect(update).toMatch(/\/S \/GTS_PDFA1 \/OutputConditionIdentifier \(sRGB IEC61966-2\.1\)/);
    expect(update).toMatch(/\/ID \[<[0-9A-F]{32}> <[0-9A-F]{32}>\]/);
    expect(update).toMatch(/\/CreationDate \(D:20260503140507\+00'00'\)/);
    expect(update).toMatch(/<xmp:CreateDate>2026-05-03T14:05:07Z<\/xmp:CreateDate>/);
    expect(update).toMatch(/\/SubFilter \/ETSI\.CAdES\.detached/);
    expect(update).toMatch(/\/Annots \[\d+ 0 R\]/);
    expect(update.endsWith("%%EOF\n")).toBe(true);

    const seal = sealOf(sealed);
    expect(seal.ranges[0]).toBe(0);
    expect((seal.ranges[2] ?? 0) + (seal.ranges[3] ?? 0)).toBe(sealed.byteLength);
    const parts = cmsParts(seal.cms);
    // The message digest attribute is the digest of the signed ranges.
    const digest = sha256Bytes(...seal.signed);
    expect(Buffer.from(parts.signedAttributes).includes(Buffer.from(digest))).toBe(true);
    const key = createPublicKey({
      key: Buffer.from(sealer.key.publicKey),
      format: "der",
      type: "spki",
    });
    expect(
      verify("sha256", parts.signedAttributes, { key, dsaEncoding: "der" }, parts.signature),
    ).toBe(true);
    expect(new X509Certificate(parts.certificate).verify(key)).toBe(true);

    // A changed byte anywhere in the ranges no longer matches the digest.
    const tampered = Uint8Array.from(sealed);
    tampered[20] = (tampered[20] ?? 0) ^ 1;
    expect(sha256Hex(Buffer.concat(sealOf(tampered).signed))).not.toBe(
      sha256Hex(Buffer.concat(seal.signed)),
    );
  });

  it("writes the same bytes each time, but for the signature itself", async () => {
    const sealer = await packageSealer(memoryKms(), null);
    const original = minimalPdf([["One page"]]);
    const blank = (pdf: Uint8Array) =>
      latin1(pdf).replace(/\/Contents <[0-9A-F]+>/, "/Contents <>");
    const [a, b] = [
      (await sealer.sealPdf(original, "T", at)).pdf,
      (await sealer.sealPdf(original, "T", at)).pdf,
    ];
    expect(blank(a)).toBe(blank(b));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("refuses a PDF it cannot seal", async () => {
    const sealer = await packageSealer(memoryKms(), null);
    const streamed = Buffer.from(
      "%PDF-1.5\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n9\n%%EOF\n",
      "latin1",
    );
    await expect(sealer.sealPdf(new Uint8Array(streamed), "T", at)).rejects.toThrow(
      /cross-reference stream/,
    );
  });

  it("refuses to seal with a retired key", async () => {
    const kms = memoryKms();
    const sealer = await packageSealer(kms, null);
    await kms.rotate(new Date("2026-06-01T00:00:00Z"));
    await expect(sealer.signManifest(new Uint8Array(1))).rejects.toThrow(/retired/);
    expect((await packageSealer(kms, null)).key.id).not.toBe(sealer.key.id);
  });

  it("names sRGB in a profile any colour engine reads", () => {
    const icc = Buffer.from(srgbProfile());
    expect(icc.readUInt32BE(0)).toBe(icc.byteLength);
    expect(icc.toString("ascii", 12, 24)).toBe("mntrRGB XYZ ");
    expect(icc.toString("ascii", 36, 40)).toBe("acsp");
    expect(icc.byteLength % 4).toBe(0);
  });

  it("carries a trusted timestamp of its signature when the profile names an authority (B-T)", async () => {
    const sealer = await packageSealer(memoryKms(), null, await memoryTimestamps());
    expect(sealer.timestampAuthority).toBe("timestamp.test");
    const sealed = (await sealer.sealPdf(minimalPdf([["One page"]]), "T", at)).pdf;
    const cms = sealOf(sealed).cms;
    // The unsigned attribute signature-time-stamp-token, by its object identifier, and its token.
    const oid = Buffer.from(der.oid(TSA_OID.signatureTimeStampToken));
    expect(Buffer.from(cms).includes(oid)).toBe(true);
    expect(Buffer.from(cms).includes(Buffer.from(der.oid(TSA_OID.tstInfo)))).toBe(true);
    const stamp = await sealer.stampPackage(sha256Bytes("package.json"));
    expect(stamp?.at).toBeInstanceOf(Date);
    // With no authority there is none, and nothing pretends otherwise.
    const bare = await packageSealer(memoryKms(), null);
    expect(await bare.stampPackage(sha256Bytes("x"))).toBeNull();
  });

  it("adds the long-term validation data after the seal, which still covers its own revision (B-LT)", async () => {
    const sealer = await packageSealer(memoryKms(), null, await memoryTimestamps());
    const sealed = (await sealer.sealPdf(minimalPdf([["One page"]]), "T", at)).pdf;
    const text = latin1(sealed);
    const { ranges } = sealOf(sealed);
    const [, , c, d] = ranges as [number, number, number, number];
    // The seal covers the first update to its %%EOF; the store is a second update after it.
    expect(text.slice(c + d - 6, c + d)).toBe("%%EOF\n");
    expect(c + d).toBeLessThan(sealed.byteLength);
    const after = text.slice(c + d);
    const dss = /\/Type \/DSS \/Certs \[([^\]]*)\] \/OCSPs \[([^\]]*)\]/.exec(after);
    // The timestamp authority's signer, CA, and root, and the self-signed key's own certificate;
    // an OCSP response for the signer and the CA, none for a root or a self-signed certificate.
    expect(dss?.[1]?.match(/ R/g)).toHaveLength(4);
    expect(dss?.[2]?.match(/ R/g)).toHaveLength(2);
    expect(after).toMatch(/\/DSS \d+ 0 R >>/);
    expect(after).toMatch(/\/Prev \d+ >>\nstartxref\n\d+\n%%EOF\n$/);
    // B-B, with no authority, has no store.
    const bare = await packageSealer(memoryKms(), null);
    expect(latin1((await bare.sealPdf(minimalPdf([["One page"]]), "T", at)).pdf)).not.toMatch(
      /\/DSS/,
    );
  });

  it("ends with a document timestamp over every byte before it, the store included (B-LTA)", async () => {
    const sealer = await packageSealer(memoryKms(), null, await memoryTimestamps());
    const sealed = (await sealer.sealPdf(minimalPdf([["One page"]]), "T", at)).pdf;
    const text = latin1(sealed);
    const stamp = text.lastIndexOf("/Type /DocTimeStamp");
    expect(stamp).toBeGreaterThan(text.indexOf("/Type /DSS"));
    expect(text.slice(stamp)).toMatch(
      /^\/Type \/DocTimeStamp \/Filter \/Adobe\.PPKLite \/SubFilter \/ETSI\.RFC3161 /,
    );
    const range = /\/ByteRange \[(\d+) (\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(text.slice(stamp));
    const [a, b, c, d] = (range?.slice(1) ?? []).map(Number) as [number, number, number, number];
    // It covers the whole file but its own token.
    expect([a, c + d]).toEqual([0, sealed.byteLength]);
    const padded = new Uint8Array(Buffer.from(text.slice(b + 1, c - 1), "hex"));
    const token = padded.subarray(0, readDer(padded).end);
    const digest = sha256Bytes(sealed.subarray(a, b), sealed.subarray(c, c + d));
    expect(Buffer.from(tokenInfo(token).digest).equals(Buffer.from(digest))).toBe(true);
    // A second field, named as the archive timestamp it is.
    expect(text).toContain("/T (Archive timestamp 1)");
  });
});
