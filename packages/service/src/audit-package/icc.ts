/**
 * The sRGB ICC profile a PDF/A file names as its output intent (ISO 19005-2, 6.2.3), built in code
 * rather than shipped as a file whose licence would need a reading: an ICC v2 display profile with
 * the IEC 61966-2-1 primaries adapted to D50 and its tone curve sampled at 1,024 points. Chromium
 * paints in device RGB, which the intent makes sRGB.
 */

const HEADER = 128;

/** s15Fixed16Number. */
const fixed = (n: number): number => Math.round(n * 65536) | 0;

function tag(signature: string, body: Buffer): { signature: string; body: Buffer } {
  return { signature, body };
}

function xyz(x: number, y: number, z: number): Buffer {
  const b = Buffer.alloc(20);
  b.write("XYZ ", 0, "ascii");
  b.writeInt32BE(fixed(x), 8);
  b.writeInt32BE(fixed(y), 12);
  b.writeInt32BE(fixed(z), 16);
  return b;
}

/** The sRGB transfer function, sampled. */
function curve(points: number): Buffer {
  const b = Buffer.alloc(12 + points * 2);
  b.write("curv", 0, "ascii");
  b.writeUInt32BE(points, 8);
  for (let i = 0; i < points; i++) {
    const v = i / (points - 1);
    const linear = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    b.writeUInt16BE(Math.round(linear * 65535), 12 + i * 2);
  }
  return b;
}

/** textDescriptionType (ICC v2), ASCII only. */
function description(text: string): Buffer {
  const ascii = Buffer.from(`${text}\0`, "ascii");
  const b = Buffer.alloc(12 + ascii.length + 4 + 4 + 2 + 1 + 67);
  b.write("desc", 0, "ascii");
  b.writeUInt32BE(ascii.length, 8);
  ascii.copy(b, 12);
  return b;
}

function text(value: string): Buffer {
  const ascii = Buffer.from(`${value}\0`, "ascii");
  const b = Buffer.alloc(8 + ascii.length);
  b.write("text", 0, "ascii");
  ascii.copy(b, 8);
  return b;
}

const pad4 = (b: Buffer): Buffer =>
  b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b;

export function srgbProfile(): Uint8Array {
  const trc = curve(1024);
  const tags = [
    tag("desc", description("sRGB IEC61966-2.1")),
    tag("cprt", text("No copyright, use freely")),
    tag("wtpt", xyz(0.9642, 1.0, 0.8249)),
    tag("rXYZ", xyz(0.4361, 0.2225, 0.0139)),
    tag("gXYZ", xyz(0.3851, 0.7169, 0.0971)),
    tag("bXYZ", xyz(0.1431, 0.0606, 0.7141)),
    tag("rTRC", trc),
    tag("gTRC", trc),
    tag("bTRC", trc),
  ];
  const table = Buffer.alloc(4 + tags.length * 12);
  table.writeUInt32BE(tags.length, 0);
  const bodies: Buffer[] = [];
  let offset = HEADER + table.length;
  // The three tone curves share one body, as profiles commonly do.
  const placed = new Map<Buffer, number>();
  tags.forEach((t, i) => {
    let at = placed.get(t.body);
    if (at === undefined) {
      at = offset;
      placed.set(t.body, at);
      const body = pad4(t.body);
      bodies.push(body);
      offset += body.length;
    }
    table.write(t.signature, 4 + i * 12, "ascii");
    table.writeUInt32BE(at, 8 + i * 12);
    table.writeUInt32BE(t.body.length, 12 + i * 12);
  });
  const header = Buffer.alloc(HEADER);
  header.writeUInt32BE(offset, 0);
  header.writeUInt32BE(0x02100000, 8); // version 2.1
  header.write("mntr", 12, "ascii");
  header.write("RGB ", 16, "ascii");
  header.write("XYZ ", 20, "ascii");
  // Date and time: 2026-01-01 00:00:00, fixed so the profile is always the same bytes.
  for (const [i, v] of [2026, 1, 1, 0, 0, 0].entries()) header.writeUInt16BE(v, 24 + i * 2);
  header.write("acsp", 36, "ascii");
  // Rendering intent 0 (perceptual) at 64; the PCS illuminant, D50.
  header.writeInt32BE(fixed(0.9642), 68);
  header.writeInt32BE(fixed(1.0), 72);
  header.writeInt32BE(fixed(0.8249), 76);
  return new Uint8Array(Buffer.concat([header, table, ...bodies]));
}
