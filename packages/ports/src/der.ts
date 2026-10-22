import { PortError } from "./errors.ts";

/**
 * The few ASN.1 DER shapes a signing key's certificate and a PDF's CMS signature need (X.690),
 * written and read in-house (ADR 0007), shared here because adapters and the service both build
 * them and adapters may not import each other. Encoding only what is used: no indefinite lengths,
 * no high tag numbers.
 */

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};

function lengthBytes(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

/** One element: its tag, its length, and its contents. */
export const tlv = (tag: number, ...contents: Uint8Array[]): Uint8Array => {
  const body = concat(contents);
  return concat([Uint8Array.of(tag), lengthBytes(body.byteLength), body]);
};

const compare = (a: Uint8Array, b: Uint8Array): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return a.length - b.length;
};

export const der = {
  sequence: (...items: Uint8Array[]) => tlv(0x30, ...items),
  /** A SET OF, its elements sorted by their encodings as DER requires. */
  set: (...items: Uint8Array[]) => tlv(0x31, ...[...items].sort(compare)),
  /**
   * An INTEGER: a non-negative one from its big-endian magnitude, or a whole number, negative ones in
   * two's complement (X.690, 8.3).
   */
  integer(value: Uint8Array | number): Uint8Array {
    if (typeof value === "number" && value < 0) return tlv(0x02, twosComplement(value));
    let bytes = typeof value === "number" ? Uint8Array.of(...bigEndian(value)) : value;
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0 && ((bytes[start + 1] ?? 0) & 0x80) === 0)
      start++;
    bytes = bytes.subarray(start);
    return tlv(0x02, ((bytes[0] ?? 0) & 0x80) !== 0 ? Uint8Array.of(0, ...bytes) : bytes);
  },
  /**
   * An OBJECT IDENTIFIER: the first two arcs as one subidentifier, `40 * a + b`, which is itself
   * base 128 when the second arc of `2.` is 48 or more (X.690, 8.19).
   */
  oid(dotted: string): Uint8Array {
    const [a = 0, b = 0, ...rest] = dotted.split(".").map(Number);
    return tlv(0x06, Uint8Array.from([40 * a + b, ...rest].flatMap(base128)));
  },
  null: () => Uint8Array.of(0x05, 0x00),
  boolean: (value: boolean) => Uint8Array.of(0x01, 0x01, value ? 0xff : 0x00),
  octets: (bytes: Uint8Array) => tlv(0x04, bytes),
  /** A BIT STRING with no unused bits, or `unused` of them in the last byte. */
  bits: (bytes: Uint8Array, unused = 0) => tlv(0x03, Uint8Array.of(unused), bytes),
  utf8: (text: string) => tlv(0x0c, new TextEncoder().encode(text)),
  /** UTCTime from 1950 through 2049, GeneralizedTime outside them, to the second (RFC 5280, 4.1.2.5). */
  time(at: Date): Uint8Array {
    const iso = at.toISOString();
    const digits = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
    const year = at.getUTCFullYear();
    return year >= 1950 && year < 2050
      ? tlv(0x17, new TextEncoder().encode(digits.slice(2)))
      : tlv(0x18, new TextEncoder().encode(digits));
  },
  /** `[n] EXPLICIT`: a constructed context tag around one element. */
  explicit: (n: number, ...items: Uint8Array[]) => tlv(0xa0 | n, ...items),
  /** `[n] IMPLICIT` over a constructed element: its tag replaced, its contents kept. */
  implicit: (n: number, element: Uint8Array) => {
    const read = readDer(element);
    return tlv(0xa0 | n, element.subarray(read.contentStart, read.end));
  },
};

/** One subidentifier in base 128, high bit set on every septet but the last. */
function base128(n: number): number[] {
  const septets: number[] = [];
  for (let v = n; ; v = Math.floor(v / 128)) {
    septets.unshift(v % 128);
    if (v < 128) break;
  }
  return septets.map((s, i) => (i < septets.length - 1 ? s | 0x80 : s));
}

/** The shortest two's complement of a negative whole number. */
function twosComplement(n: number): Uint8Array {
  let width = 1;
  while (n < -(2 ** (8 * width - 1))) width++;
  const bytes = new Uint8Array(width);
  let v = BigInt(n) + (1n << BigInt(8 * width));
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return bytes;
}

function bigEndian(n: number): number[] {
  const bytes: number[] = [];
  for (let v = n; ; v = Math.floor(v / 256)) {
    bytes.unshift(v % 256);
    if (v < 256) break;
  }
  return bytes;
}

/** One element read at `offset`: its tag and where its contents start and it ends. */
export interface DerElement {
  tag: number;
  start: number;
  contentStart: number;
  end: number;
}

export function readDer(bytes: Uint8Array, offset = 0): DerElement {
  const tag = bytes[offset];
  const first = bytes[offset + 1];
  if (tag === undefined || first === undefined) throw new RangeError("The DER ends early.");
  if ((tag & 0x1f) === 0x1f) throw new RangeError("The DER uses a high tag number.");
  let length = first;
  let contentStart = offset + 2;
  if (first & 0x80) {
    const count = first & 0x7f;
    if (count === 0 || count > 4) throw new RangeError("The DER length is not definite.");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + (bytes[offset + 2 + i] ?? 0);
    contentStart += count;
  }
  const end = contentStart + length;
  if (end > bytes.length) throw new RangeError("The DER ends early.");
  return { tag, start: offset, contentStart, end };
}

/** The elements inside a constructed element, in order; none may run past the parent's end. */
export function derChildren(bytes: Uint8Array, parent: DerElement): DerElement[] {
  const out: DerElement[] = [];
  for (let at = parent.contentStart; at < parent.end; ) {
    const child = readDer(bytes, at);
    if (child.end > parent.end) throw new RangeError("The DER runs past its parent.");
    out.push(child);
    at = child.end;
  }
  return out;
}

/** The element, when its tag is `tag`; a RangeError naming `what` otherwise. */
export function derTagged(element: DerElement | undefined, tag: number, what: string): DerElement {
  if (element?.tag !== tag) throw new RangeError(`The DER's ${what} is not where it should be.`);
  return element;
}

/** The dotted form of an OBJECT IDENTIFIER element. */
export function readOid(bytes: Uint8Array, element: DerElement): string {
  derTagged(element, 0x06, "object identifier");
  const arcs: number[] = [];
  let value = 0;
  for (let i = element.contentStart; i < element.end; i++) {
    const byte = bytes[i] ?? 0;
    value = value * 128 + (byte & 0x7f);
    if (byte & 0x80) continue;
    if (arcs.length === 0)
      arcs.push(value < 80 ? Math.floor(value / 40) : 2, value < 80 ? value % 40 : value - 80);
    else arcs.push(value);
    value = 0;
  }
  return arcs.join(".");
}

/** An element's contents: the bytes after its header. */
export const derContents = (bytes: Uint8Array, e: DerElement): Uint8Array =>
  bytes.subarray(e.contentStart, e.end);

/** The bytes of an element, header and all. */
export const derBytes = (bytes: Uint8Array, e: DerElement): Uint8Array =>
  bytes.subarray(e.start, e.end);

/** PEM armour around DER (RFC 7468). */
export function pem(label: string, bytes: Uint8Array): string {
  const b64 = Buffer.from(bytes).toString("base64");
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

/** The DER inside every PEM block with that label, in order. */
export function fromPem(label: string, text: string): Uint8Array[] {
  const pattern = new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`, "g");
  return [...text.matchAll(pattern)].map(
    (m) => new Uint8Array(Buffer.from((m[1] ?? "").replace(/\s+/g, ""), "base64")),
  );
}

/** SHA-1's OBJECT IDENTIFIER, which an OCSP CertID names an issuer by and an old signer digests with. */
export const SHA1_OID = "1.3.14.3.2.26";

/**
 * The instant a UTCTime (`YYMMDDhhmmssZ`, its years 1950 to 2049, RFC 5280, 4.1.2.5.1) or a
 * GeneralizedTime (`YYYYMMDDhhmmssZ`, with fractions) element states; a RangeError for any other.
 */
export function readTime(bytes: Uint8Array, e: DerElement | undefined): Date {
  const utc = e?.tag === 0x17;
  const text = new TextDecoder().decode(
    derContents(bytes, derTagged(e, utc ? 0x17 : 0x18, "time")),
  );
  const m = (
    utc
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})()Z$/
      : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\.\d+)?Z$/
  ).exec(text);
  if (!m) throw new RangeError("A time does not parse.");
  const [, y = "", mo, d, h, mi, s, f = ""] = m;
  const year = utc ? `${Number(y) >= 50 ? "19" : "20"}${y}` : y;
  return new Date(`${year}-${mo}-${d}T${h}:${mi}:${s}${f}Z`);
}

/** `read`, a parse that throws on malformed DER, answering `refusal()` for any error but a port's. */
export function parsedOr<T>(refusal: () => PortError, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof PortError) throw error;
    throw refusal();
  }
}
