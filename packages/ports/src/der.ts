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
  /** A non-negative INTEGER from its big-endian magnitude, or a small number. */
  integer(value: Uint8Array | number): Uint8Array {
    let bytes = typeof value === "number" ? Uint8Array.of(...bigEndian(value)) : value;
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0 && ((bytes[start + 1] ?? 0) & 0x80) === 0)
      start++;
    bytes = bytes.subarray(start);
    return tlv(0x02, ((bytes[0] ?? 0) & 0x80) !== 0 ? Uint8Array.of(0, ...bytes) : bytes);
  },
  oid(dotted: string): Uint8Array {
    const [a = 0, b = 0, ...rest] = dotted.split(".").map(Number);
    const out = [40 * a + b];
    for (const arc of rest) {
      const septets: number[] = [];
      for (let v = arc; ; v = Math.floor(v / 128)) {
        septets.unshift(v % 128);
        if (v < 128) break;
      }
      out.push(...septets.map((s, i) => (i < septets.length - 1 ? s | 0x80 : s)));
    }
    return tlv(0x06, Uint8Array.from(out));
  },
  null: () => Uint8Array.of(0x05, 0x00),
  boolean: (value: boolean) => Uint8Array.of(0x01, 0x01, value ? 0xff : 0x00),
  octets: (bytes: Uint8Array) => tlv(0x04, bytes),
  /** A BIT STRING with no unused bits, or `unused` of them in the last byte. */
  bits: (bytes: Uint8Array, unused = 0) => tlv(0x03, Uint8Array.of(unused), bytes),
  utf8: (text: string) => tlv(0x0c, new TextEncoder().encode(text)),
  /** UTCTime through 2049, GeneralizedTime after, to the second (RFC 5280, 4.1.2.5). */
  time(at: Date): Uint8Array {
    const iso = at.toISOString();
    const digits = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
    const year = at.getUTCFullYear();
    return year < 2050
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

/** The elements inside a constructed element, in order. */
export function derChildren(bytes: Uint8Array, parent: DerElement): DerElement[] {
  const out: DerElement[] = [];
  for (let at = parent.contentStart; at < parent.end; ) {
    const child = readDer(bytes, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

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
