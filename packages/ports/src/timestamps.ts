import { der, derBytes, derChildren, readDer } from "./der.ts";
import { PortError } from "./errors.ts";
import { OID } from "./x509.ts";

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
   * reads), its token (a CMS SignedData of TSTInfo), and the time it states. Refuses with
   * `provider_error` when the authority is away, refuses, or answers for another digest.
   */
  timestamp(digest: Uint8Array): Promise<Timestamp>;
}

export interface Timestamp {
  response: Uint8Array;
  token: Uint8Array;
  at: Date;
}

export const TSA_OID = {
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  signatureTimeStampToken: "1.2.840.113549.1.9.16.2.14",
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

/** The time a GeneralizedTime states: `20261014170927Z`, with optional fractions. */
function generalizedTime(text: string): Date {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/.exec(text);
  if (!m) throw bad("states no time");
  const [, y, mo, d, h, mi, s, f] = m;
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${f ?? ""}Z`);
}

/** The TSTInfo inside a token: its message imprint's digest, its time, and its nonce. */
export function tokenInfo(token: Uint8Array): {
  digest: Uint8Array;
  at: Date;
  nonce: Uint8Array | null;
} {
  const [, content] = derChildren(token, readDer(token));
  if (!content) throw bad("carries no token");
  const signedData = readDer(token, content.contentStart);
  const encap = derChildren(token, signedData)[2];
  if (!encap) throw bad("carries no content");
  const [, wrapped] = derChildren(token, encap);
  if (!wrapped) throw bad("carries no TSTInfo");
  const octets = readDer(token, wrapped.contentStart);
  const info = token.subarray(octets.contentStart, octets.end);
  const fields = derChildren(info, readDer(info));
  const imprint = fields[2];
  const time = fields[4];
  if (!imprint || !time) throw bad("is incomplete");
  const hashed = derChildren(info, imprint)[1];
  if (!hashed) throw bad("names no digest");
  const nonce = fields.slice(5).find((f) => f.tag === 0x02);
  return {
    digest: info.subarray(hashed.contentStart, hashed.end),
    at: generalizedTime(new TextDecoder().decode(info.subarray(time.contentStart, time.end))),
    nonce: nonce ? derBytes(info, nonce) : null,
  };
}

const same = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);

/**
 * Reads a TimeStampResp: granted (status 0 or 1), with a token for exactly `digest` and `nonce`.
 * The token's signature is the reader's to check against the authority's certificate.
 */
export function readTimestampResponse(
  response: Uint8Array,
  digest: Uint8Array,
  nonce: Uint8Array,
): Timestamp {
  let fields: ReturnType<typeof derChildren>;
  try {
    fields = derChildren(response, readDer(response));
  } catch {
    throw bad("does not parse");
  }
  const [status, token] = fields;
  const code = status && derChildren(response, status)[0];
  const granted = code ? (response[code.end - 1] ?? 9) : 9;
  if (granted > 1 || !token) throw bad("refuses the request");
  const bytes = derBytes(response, token);
  const info = tokenInfo(bytes);
  if (!same(info.digest, digest)) throw bad("is for another digest");
  if (info.nonce && !same(info.nonce, der.integer(nonce))) throw bad("is for another request");
  return { response, token: bytes, at: info.at };
}
