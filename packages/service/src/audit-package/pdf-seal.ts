import { sha256Bytes } from "../hash.ts";
import { srgbProfile } from "./icc.ts";

/**
 * Makes the rendered PDF an archival, sealed record in one incremental update appended to it
 * (docs/audit-package.md, The seal; ISO 32000-1, 7.5.6), written in-house (ADR 0007) as the ZIP is:
 *
 * - PDF/A-2b (ISO 19005-2): XMP metadata naming the part and conformance, an sRGB output intent,
 *   an Info dictionary the XMP matches, and a file identifier in the trailer;
 * - a PAdES baseline B-B seal (ETSI EN 319 142-1): an invisible signature field on the first page
 *   whose CMS signature covers every byte but its own, so a PDF reader shows the file unchanged
 *   since OfRecord sealed it.
 *
 * It reads a PDF with a classic cross-reference table, which Chromium and the test renderer write,
 * and refuses one with a cross-reference stream. Everything it writes depends only on the PDF, the
 * title, the instant, and the certificate, but for the signature itself.
 */

export interface SealInput {
  pdf: Uint8Array;
  title: string;
  /** When the package was generated: the dates in the Info dictionary, the XMP, and the seal. */
  at: Date;
  /** The signing key's certificate first, then its issuers. */
  certificates: readonly Uint8Array[];
  /** Answers the CMS signature for the SHA-256 of the signed byte ranges. */
  signDigest: (digest: Uint8Array) => Promise<Uint8Array>;
  /** Room for a timestamp token in the signature, when one is added (B-T). */
  timestamped?: boolean;
}

const latin1 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
const unsupported = (why: string) => new Error(`The PDF cannot be sealed: ${why}.`);

/** The end of the `<< … >>` starting at `at`, skipping strings and hex strings. */
function dictEnd(text: string, at: number): number {
  if (!text.startsWith("<<", at)) throw unsupported("a dictionary was expected");
  let depth = 0;
  let i = at;
  while (i < text.length) {
    if (text.startsWith("<<", i)) {
      depth++;
      i += 2;
    } else if (text.startsWith(">>", i)) {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else if (text[i] === "(") {
      i = stringEnd(text, i);
    } else if (text[i] === "<") {
      i = text.indexOf(">", i) + 1;
    } else i++;
  }
  throw unsupported("a dictionary does not end");
}

/** The end of the literal string at `at`, with nested parentheses and escapes. */
function stringEnd(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  throw unsupported("a string does not end");
}

const skipSpace = (text: string, at: number): number => {
  let i = at;
  while (/\s/.test(text[i] ?? "")) i++;
  return i;
};

/** One cross-reference section's entries into `offsets`, older ones never replacing newer. */
function readSection(text: string, at: number, offsets: Map<number, number>): number {
  if (!text.startsWith("xref", at)) throw unsupported("it uses a cross-reference stream");
  const header = /\s*(\d+)\s+(\d+)[ \t]*\r?\n/y;
  let pos = skipSpace(text, at + 4);
  while (!text.startsWith("trailer", pos)) {
    header.lastIndex = pos;
    const m = header.exec(text);
    if (!m) throw unsupported("its cross-reference table does not parse");
    pos = header.lastIndex;
    const [first, count] = [Number(m[1]), Number(m[2])];
    for (let i = 0; i < count; i++, pos += 20) {
      const entry = /^(\d{10}) \d{5} ([nf])/.exec(text.slice(pos, pos + 20));
      if (!entry) throw unsupported("a cross-reference entry does not parse");
      if (entry[2] === "n" && !offsets.has(first + i)) offsets.set(first + i, Number(entry[1]));
    }
    pos = skipSpace(text, pos);
  }
  return skipSpace(text, pos + "trailer".length);
}

/** Every object's offset from the cross-reference sections, the newest winning, and the trailer. */
function readXref(
  text: string,
  startxref: number,
): { offsets: Map<number, number>; trailer: string } {
  const offsets = new Map<number, number>();
  let trailer: string | null = null;
  for (let at: number | null = startxref; at !== null; ) {
    const start = readSection(text, at, offsets);
    const dict = text.slice(start, dictEnd(text, start));
    trailer ??= dict;
    const prev = /\/Prev\s+(\d+)/.exec(dict);
    at = prev ? Number(prev[1]) : null;
  }
  return { offsets, trailer: trailer ?? "" };
}

/** The dictionary of object `num`. */
function objectDict(text: string, offsets: Map<number, number>, num: number): string {
  const at = offsets.get(num);
  if (at === undefined) throw unsupported(`object ${num} is not in its table`);
  const head = /\s*\d+\s+\d+\s+obj\s*/y;
  head.lastIndex = at;
  if (!head.exec(text)) throw unsupported(`object ${num} does not start where its table says`);
  return text.slice(head.lastIndex, dictEnd(text, head.lastIndex));
}

const refIn = (dict: string, key: string): number | null => {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict);
  return m ? Number(m[1]) : null;
};

/** The first page, down the page tree from the catalog. */
function firstPage(text: string, offsets: Map<number, number>, catalog: string): number {
  let node = refIn(catalog, "Pages");
  for (let depth = 0; node !== null && depth < 32; depth++) {
    const dict = objectDict(text, offsets, node);
    if (!/\/Type\s*\/Pages\b/.test(dict)) return node;
    const kid = /\/Kids\s*\[\s*(\d+)\s+\d+\s+R/.exec(dict);
    node = kid ? Number(kid[1]) : null;
  }
  throw unsupported("it has no first page");
}

/** A PDF date, `D:20261014170927+00'00'`. */
const pdfDate = (at: Date): string => {
  const d = at.toISOString();
  return `D:${d.slice(0, 4)}${d.slice(5, 7)}${d.slice(8, 10)}${d.slice(11, 13)}${d.slice(14, 16)}${d.slice(17, 19)}+00'00'`;
};
const xmpDate = (at: Date): string => `${at.toISOString().slice(0, 19)}Z`;

/** A text string as UTF-16BE with its byte order mark, in hex. */
const pdfText = (value: string): string => {
  const bytes = Buffer.from(value, "utf16le").swap16();
  return `<FEFF${bytes.toString("hex").toUpperCase()}>`;
};

const xmlEscape = (s: string): string =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const PRODUCER = "OfRecord";

function xmp(title: string, at: Date): Buffer {
  const date = xmpDate(at);
  return Buffer.from(
    `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
<dc:format>application/pdf</dc:format>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(title)}</rdf:li></rdf:Alt></dc:title>
<xmp:CreateDate>${date}</xmp:CreateDate>
<xmp:ModifyDate>${date}</xmp:ModifyDate>
<xmp:MetadataDate>${date}</xmp:MetadataDate>
<xmp:CreatorTool>${PRODUCER}</xmp:CreatorTool>
<pdf:Producer>${PRODUCER}</pdf:Producer>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`,
    "utf8",
  );
}

const stream = (dict: string, data: Uint8Array) =>
  Buffer.concat([
    Buffer.from(`<< ${dict} /Length ${data.byteLength} >>\nstream\n`, "latin1"),
    data,
    Buffer.from("\nendstream", "latin1"),
  ]);

const BYTE_RANGE_PLACEHOLDER = "/ByteRange [0 0000000000 0000000000 0000000000]";

/** The page's dictionary with the widget added to its annotations. */
function withWidget(page: string, widget: number): string {
  if (/\/Annots\s*\[/.test(page)) return page.replace(/\/Annots\s*\[/, `/Annots [${widget} 0 R `);
  if (/\/Annots\b/.test(page))
    throw unsupported("its first page's annotations are an indirect array");
  return `${page.slice(0, -2)} /Annots [${widget} 0 R] >>`;
}

/** The file's last revision: where its table is, every object's offset, its trailer, size, and catalog. */
function readTail(text: string) {
  const tail = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text.slice(-1024));
  if (!tail) throw unsupported("it has no startxref");
  const startxref = Number(tail[1]);
  const { offsets, trailer } = readXref(text, startxref);
  const size = Number(/\/Size\s+(\d+)/.exec(trailer)?.[1]);
  const root = refIn(trailer, "Root");
  if (!size || root === null) throw unsupported("its trailer names no size or root");
  if (/\/Encrypt\b/.test(trailer)) throw unsupported("it is encrypted");
  return { startxref, offsets, trailer, size, root, catalog: objectDict(text, offsets, root) };
}

/** What the update builds on: the trailer's size and root, the catalog, and the first page. */
function readForSeal(text: string) {
  const { startxref, offsets, size, root, catalog } = readTail(text);
  if (/\/(Metadata|AcroForm|OutputIntents)\b/.test(catalog)) {
    throw unsupported("its catalog already names metadata, a form, or an output intent");
  }
  const pageNum = firstPage(text, offsets, catalog);
  return { startxref, size, root, catalog, pageNum, page: objectDict(text, offsets, pageNum) };
}

const pdfObject = (body: string) => Buffer.from(body, "latin1");

/** The objects the update writes, by number: the catalog and first page again, then the new ones. */
function updateObjects(input: SealInput, read: ReturnType<typeof readForSeal>, capacity: number) {
  const [meta, icc, intent, sig, field, ap, info] = [0, 1, 2, 3, 4, 5, 6].map(
    (i) => read.size + i,
  ) as [number, number, number, number, number, number, number];
  const date = pdfDate(input.at);
  const objects: [number, Buffer][] = [
    [
      read.root,
      pdfObject(
        `${read.catalog.slice(0, -2)} /Metadata ${meta} 0 R /OutputIntents [${intent} 0 R] /AcroForm << /Fields [${field} 0 R] /SigFlags 3 >> >>`,
      ),
    ],
    [read.pageNum, pdfObject(withWidget(read.page, field))],
    [meta, stream("/Type /Metadata /Subtype /XML", xmp(input.title, input.at))],
    [icc, stream("/N 3", srgbProfile())],
    [
      intent,
      pdfObject(
        `<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB IEC61966-2.1) /Info (sRGB IEC61966-2.1) /DestOutputProfile ${icc} 0 R >>`,
      ),
    ],
    [
      sig,
      pdfObject(
        `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached ${BYTE_RANGE_PLACEHOLDER} /Contents <${"0".repeat(capacity * 2)}> /M (${date}) /Name (${PRODUCER}) >>`,
      ),
    ],
    [
      field,
      pdfObject(
        `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Package seal) /V ${sig} 0 R /Rect [0 0 0 0] /F 132 /P ${read.pageNum} 0 R /AP << /N ${ap} 0 R >> >>`,
      ),
    ],
    [ap, stream("/Type /XObject /Subtype /Form /BBox [0 0 0 0]", new Uint8Array())],
    [
      info,
      pdfObject(
        `<< /Title ${pdfText(input.title)} /Creator (${PRODUCER}) /Producer (${PRODUCER}) /CreationDate (${date}) /ModDate (${date}) >>`,
      ),
    ],
  ];
  return { objects, sig, info, size: read.size + 7 };
}

/** The cross-reference section for objects at the given offsets, in runs of consecutive numbers. */
function xrefSection(at: ReadonlyMap<number, number>): string {
  const nums = [...at.keys()].sort((a, b) => a - b);
  let xref = "xref\n";
  let i = 0;
  while (i < nums.length) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === (nums[j] as number) + 1) j++;
    xref += `${nums[i]} ${j - i + 1}\n`;
    for (const num of nums.slice(i, j + 1)) {
      xref += `${String(at.get(num)).padStart(10, "0")} 00000 n \n`;
    }
    i = j + 1;
  }
  return xref;
}

/** Fills the byte ranges, then the CMS signature over them, into the update's placeholders. */
async function signInPlace(
  file: Buffer,
  sigAt: number,
  capacity: number,
  signDigest: SealInput["signDigest"],
): Promise<void> {
  // The signed ranges: everything but the hex string of /Contents, angle brackets included.
  const rangeAt = file.indexOf(BYTE_RANGE_PLACEHOLDER, sigAt, "latin1");
  const contentsStart = file.indexOf("/Contents <", sigAt, "latin1") + "/Contents ".length;
  const contentsEnd = contentsStart + capacity * 2 + 2;
  const ranges = [0, contentsStart, contentsEnd, file.byteLength - contentsEnd];
  const written = `/ByteRange [${ranges.map((n, i) => (i === 0 ? String(n) : String(n).padEnd(10, " "))).join(" ")}]`;
  if (written.length !== BYTE_RANGE_PLACEHOLDER.length)
    throw unsupported("it is too large to seal");
  file.write(written, rangeAt, "latin1");
  const digest = sha256Bytes(file.subarray(0, contentsStart), file.subarray(contentsEnd));
  const cms = Buffer.from(await signDigest(digest));
  if (cms.byteLength > capacity) throw new Error("The seal's signature is larger than its space.");
  file.write(cms.toString("hex").toUpperCase(), contentsStart + 1, "latin1");
}

/** The archival, sealed PDF. */
export async function sealPdf(input: SealInput): Promise<Uint8Array> {
  const read = readForSeal(latin1(input.pdf));
  // A timestamp token carries the authority's certificates, a few kilobytes.
  const capacity =
    input.certificates.reduce((n, c) => n + c.byteLength, 0) + (input.timestamped ? 24_576 : 4096);
  const update = updateObjects(input, read, capacity);
  const id = Buffer.from(sha256Bytes(input.pdf).subarray(0, 16)).toString("hex").toUpperCase();

  const { file, at } = appendUpdate(input.pdf, update.objects, {
    size: update.size,
    root: read.root,
    rest: `/Info ${update.info} 0 R /ID [<${id}> <${id}>]`,
    prev: read.startxref,
  });
  await signInPlace(file, at.get(update.sig) as number, capacity, input.signDigest);
  return new Uint8Array(file);
}

/**
 * One incremental update (ISO 32000-1, 7.5.6) appended to `pdf`: its objects, a cross-reference
 * section for them, and a trailer naming the size, the root, `rest`, and the table before.
 */
function appendUpdate(
  pdf: Uint8Array,
  objects: readonly [number, Buffer][],
  trailer: { size: number; root: number; rest: string; prev: number },
): { file: Buffer; at: Map<number, number> } {
  const chunks: Buffer[] = [Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength)];
  // A file that does not end its last line gets one, so the update starts on its own line.
  if (pdf.at(-1) !== 0x0a) chunks.push(Buffer.from("\n"));
  let length = chunks.reduce((n, c) => n + c.byteLength, 0);
  const at = new Map<number, number>();
  for (const [num, body] of objects) {
    at.set(num, length);
    const piece = Buffer.concat([pdfObject(`${num} 0 obj\n`), body, pdfObject("\nendobj\n")]);
    chunks.push(piece);
    length += piece.byteLength;
  }
  chunks.push(
    pdfObject(
      `${xrefSection(at)}trailer\n<< /Size ${trailer.size} /Root ${trailer.root} 0 R ${trailer.rest} /Prev ${trailer.prev} >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );
  return { file: Buffer.concat(chunks), at };
}

/** The trailer's `/Info` and `/ID`, which a later update repeats. */
const trailerRest = (trailer: string) =>
  [/\/Info\s+\d+\s+\d+\s+R/, /\/ID\s*\[[^\]]*\]/]
    .map((pattern) => pattern.exec(trailer)?.[0] ?? "")
    .join(" ");

/** What a Document Security Store holds (ETSI EN 319 142-1, 5.4.2): certificates, OCSP responses, CRLs, DER. */
export interface DssContents {
  certificates: readonly Uint8Array[];
  ocsps: readonly Uint8Array[];
  crls: readonly Uint8Array[];
}

/** Each distinct value once, in order. */
const distinct = (items: readonly Uint8Array[]) => {
  const seen = new Set<string>();
  return items.filter((b) => {
    const key = Buffer.from(b).toString("base64");
    return !seen.has(key) && Boolean(seen.add(key));
  });
};

/**
 * Makes a sealed PDF PAdES baseline B-LT (ETSI EN 319 142-1, 5.4): a second incremental update after
 * the signature, which it leaves covering exactly the bytes it covered, adds a Document Security
 * Store to the catalog holding every certificate of the signer's and the timestamp authority's
 * chains and the OCSP responses and CRLs that showed them unrevoked when sealed, as pyHanko's
 * `DocumentSecurityStore.add_dss` does after signing (`sign/validation/dss.py`); on a PDF that has
 * one already, it adds to it. It writes no VRI dictionary, which pyHanko notes current PAdES
 * validators do not rely on.
 */
export function appendDss(pdf: Uint8Array, contents: DssContents): Uint8Array {
  const text = latin1(pdf);
  const tail = readTail(text);
  // A renewal adds to the store the seal made, as pyHanko's `DocumentSecurityStore.read_dss` does.
  const existing = refIn(tail.catalog, "DSS");
  const before = existing === null ? "" : objectDict(text, tail.offsets, existing);
  const kept = (key: string) => /\[([^\]]*)\]/.exec(before.split(`/${key}`)[1] ?? "")?.[1]?.trim();
  let next = tail.size;
  const objects: [number, Buffer][] = [];
  const streams = (items: readonly Uint8Array[]) =>
    distinct(items).map((bytes) => {
      objects.push([next, stream("", bytes)]);
      return `${next++} 0 R`;
    });
  const lists: [string, string[]][] = [
    ["Certs", streams(contents.certificates)],
    ["OCSPs", streams(contents.ocsps)],
    ["CRLs", streams(contents.crls)],
  ];
  const dss = existing ?? next++;
  const listed = lists
    .map(([key, refs]) => [key, [kept(key), ...refs].filter(Boolean)] as const)
    .map(([key, refs]) => (refs.length > 0 ? ` /${key} [${refs.join(" ")}]` : ""))
    .join("");
  objects.push([dss, pdfObject(`<< /Type /DSS${listed} >>`)]);
  if (existing === null)
    objects.unshift([tail.root, pdfObject(`${tail.catalog.slice(0, -2)} /DSS ${dss} 0 R >>`)]);
  const { file } = appendUpdate(pdf, objects, {
    size: next,
    root: tail.root,
    rest: trailerRest(tail.trailer),
    prev: tail.startxref,
  });
  return new Uint8Array(file);
}

/** Room for a document timestamp's token: the authority's signature and certificates, a few kilobytes. */
const DOCUMENT_TIMESTAMP_CAPACITY = 24_576;

/**
 * Makes a B-LT seal PAdES baseline B-LTA (ETSI EN 319 142-1, 5.5): one more incremental update adds
 * a document timestamp, an invisible signature field whose `/Contents` is an RFC 3161 token over
 * every byte before it, Document Security Store included (`/SubFilter /ETSI.RFC3161`), as pyHanko's
 * `PdfTimeStamper.timestamp_pdf` does after `add_dss` (`sign/signers/pdf_signer.py`,
 * `post_signature_processing`). It protects the validation data with a third party's time, so the
 * seal still validates after the certificates and revocation answers it holds have ended.
 * `stamp` answers the token for a SHA-256 digest. The `n`th archive timestamp is named so.
 */
export async function appendDocumentTimestamp(
  pdf: Uint8Array,
  stamp: (digest: Uint8Array) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const text = latin1(pdf);
  const tail = readTail(text);
  const pageNum = firstPage(text, tail.offsets, tail.catalog);
  const page = objectDict(text, tail.offsets, pageNum);
  if (!/\/Fields\s*\[/.test(tail.catalog)) throw unsupported("it has no signature field to add to");
  // Numbered after those before it, so a renewed seal reads "Archive timestamp 2".
  const n = (text.match(/\/Type \/DocTimeStamp/g)?.length ?? 0) + 1;
  const [sig, field, ap] = [tail.size, tail.size + 1, tail.size + 2];
  const objects: [number, Buffer][] = [
    [tail.root, pdfObject(tail.catalog.replace(/\/Fields\s*\[/, `/Fields [${field} 0 R `))],
    [pageNum, pdfObject(withWidget(page, field))],
    [
      sig,
      pdfObject(
        `<< /Type /DocTimeStamp /Filter /Adobe.PPKLite /SubFilter /ETSI.RFC3161 ${BYTE_RANGE_PLACEHOLDER} /Contents <${"0".repeat(DOCUMENT_TIMESTAMP_CAPACITY * 2)}> >>`,
      ),
    ],
    [
      field,
      pdfObject(
        `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Archive timestamp ${n}) /V ${sig} 0 R /Rect [0 0 0 0] /F 132 /P ${pageNum} 0 R /AP << /N ${ap} 0 R >> >>`,
      ),
    ],
    [ap, stream("/Type /XObject /Subtype /Form /BBox [0 0 0 0]", new Uint8Array())],
  ];
  const rest = trailerRest(tail.trailer);
  const { file, at } = appendUpdate(pdf, objects, {
    size: tail.size + 3,
    root: tail.root,
    rest,
    prev: tail.startxref,
  });
  await signInPlace(file, at.get(sig) as number, DOCUMENT_TIMESTAMP_CAPACITY, stamp);
  return new Uint8Array(file);
}
