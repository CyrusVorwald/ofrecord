/**
 * The protocol buffers subset Speech-to-Text's streaming call needs, written in-house (ADR 0007,
 * section 2, as the DER writer): varints, length-delimited fields, and fixed 32-bit floats, encoded
 * for the few request fields the adapter sends and decoded with every length checked, so a
 * malformed reply ends in an error and never reads past its bytes.
 */

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

function varint(value: number): Uint8Array {
  const out: number[] = [];
  let v = value;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Uint8Array.from(out);
}

const key = (field: number, wire: number) => varint(field * 8 + wire);

/** A message's fields, each from the helpers below, in order. */
export const message = (...fields: Uint8Array[]) => concat(fields);
export const bytesField = (field: number, value: Uint8Array) =>
  concat([key(field, 2), varint(value.length), value]);
export const stringField = (field: number, value: string) =>
  bytesField(field, new TextEncoder().encode(value));
export const messageField = (field: number, ...fields: Uint8Array[]) =>
  bytesField(field, message(...fields));
export const intField = (field: number, value: number) => concat([key(field, 0), varint(value)]);
export const boolField = (field: number, value: boolean) => intField(field, value ? 1 : 0);
export const floatField = (field: number, value: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, value, true);
  return concat([key(field, 5), b]);
};

/** One decoded field: a varint as a number, a fixed width as its bytes, a length-delimited as its bytes. */
export interface Decoded {
  field: number;
  wire: 0 | 1 | 2 | 5;
  value: number | Uint8Array;
}

class ProtobufError extends Error {}

function readVarint(bytes: Uint8Array, start: number): [number, number] {
  let value = 0;
  let scale = 1;
  for (let at = start; at < bytes.length && at < start + 10; at++) {
    const b = bytes[at] as number;
    value += (b & 0x7f) * scale;
    scale *= 128;
    if (!(b & 0x80)) return [value, at + 1];
  }
  throw new ProtobufError("A varint runs past its message.");
}

const widths = { 1: 8, 5: 4 } as const;

/** The field at `at`, and where the next begins. */
function readField(bytes: Uint8Array, at: number): [Decoded, number] {
  const [tag, next] = readVarint(bytes, at);
  const field = Math.floor(tag / 8);
  const wire = tag % 8;
  if (field < 1) throw new ProtobufError("A field number is zero.");
  if (wire === 0) {
    const [value, after] = readVarint(bytes, next);
    return [{ field, wire, value }, after];
  }
  let start = next;
  let length: number;
  if (wire === 2) [length, start] = readVarint(bytes, next);
  else if (wire === 1 || wire === 5) length = widths[wire];
  else throw new ProtobufError("A wire type is not known.");
  if (start + length > bytes.length) throw new ProtobufError("A field runs past its message.");
  return [{ field, wire, value: bytes.subarray(start, start + length) }, start + length];
}

/** The fields of one message, in order; throws `ProtobufError` on any length past the bytes. */
export function decode(bytes: Uint8Array): Decoded[] {
  const out: Decoded[] = [];
  let at = 0;
  while (at < bytes.length) {
    const [decoded, next] = readField(bytes, at);
    out.push(decoded);
    at = next;
  }
  return out;
}

/** Every value of `field` that is length-delimited. */
export const embedded = (fields: Decoded[], field: number): Uint8Array[] =>
  fields.flatMap((f) => (f.field === field && f.wire === 2 ? [f.value as Uint8Array] : []));
/** The last varint value of `field`, or zero, as protocol buffers read an absent scalar. */
export const scalar = (fields: Decoded[], field: number): number => {
  const f = fields.findLast((x) => x.field === field && x.wire === 0);
  return (f?.value as number | undefined) ?? 0;
};
export const text = (fields: Decoded[], field: number): string => {
  const [last] = embedded(fields, field).slice(-1);
  return last ? new TextDecoder().decode(last) : "";
};
