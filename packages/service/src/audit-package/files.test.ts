import { randomBytes } from "node:crypto";
import type { AuditBundle } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../hash.ts";
import { zipEntries } from "../testing/zip-entries.ts";
import { validZipPath, zipWriter } from "../zip.ts";
import { addCitedFiles, type PackageFile, packageFilePath, planPackageFiles } from "./files.ts";

const hash = (n: number) => String(n).repeat(64).slice(0, 64);

/** A bundle of Cases whose Evidence cites files of the given sizes, by hash number, in order. */
function bundleCiting(cases: { sha: number; size: number }[][]): AuditBundle {
  return {
    cases: cases.map((items, ci) => ({
      id: `case-${ci}`,
      evidence: items.map((f, i) => ({
        id: `ev-${ci}-${i}`,
        document: {
          id: `doc-${f.sha}`,
          file: {
            id: `file-${f.sha}`,
            sha256: hash(f.sha),
            size_bytes: f.size,
            content_type: "text/plain",
            original_name: `Doc ${f.sha}.txt`,
          },
          bytes_included: false,
          bytes_path: null,
          bytes_left_out: "not_asked",
        },
      })),
    })),
  } as unknown as AuditBundle;
}

const documentsOf = (b: AuditBundle) =>
  b.cases.flatMap((c) => c.evidence.flatMap((x) => (x.document ? [x.document] : [])));

describe("evidence files in a package", () => {
  it("takes each distinct file once, however large, sorted by path", () => {
    // Quality B-3: no limit of file bytes, so nothing cited is left out.
    const GiB = 1024 * 1024 * 1024;
    const bundle = bundleCiting([
      [
        { sha: 2, size: GiB },
        { sha: 1, size: 40 },
        { sha: 2, size: GiB },
      ],
      [{ sha: 3, size: 2 * GiB }],
    ]);
    const plan = planPackageFiles(bundle, { include: true });
    expect(plan.files.map((f) => f.sha256)).toEqual([hash(1), hash(2), hash(3)]);
    expect(documentsOf(plan.bundle).map((d) => [d.bytes_included, d.bytes_left_out])).toEqual([
      [true, null],
      [true, null],
      [true, null],
      [true, null],
    ]);
    expect(documentsOf(plan.bundle)[1]?.bytes_path).toBe(`files/${hash(1)}-Doc 1.txt`);
  });

  it("holds none when asked for none", () => {
    const plan = planPackageFiles(bundleCiting([[{ sha: 1, size: 1 }]]), { include: false });
    expect(plan.files).toEqual([]);
    expect(documentsOf(plan.bundle)[0]).toMatchObject({
      bytes_included: false,
      bytes_path: null,
      bytes_left_out: "not_asked",
    });
  });

  it("names each file by its hash and a name any system opens", () => {
    const sha = hash(7);
    expect(packageFilePath(sha, "Quote.pdf")).toBe(`files/${sha}-Quote.pdf`);
    const odd = packageFilePath(sha, '../a/b\\c:d*e?"f<g>h|\u0001.pdf');
    expect(odd).toBe(`files/${sha}-.._a_b_c_d_e__f_g_h__.pdf`);
    expect(validZipPath(odd)).toBe(true);
    const long = packageFilePath(sha, `${"x".repeat(300)}.docx`);
    expect(long.endsWith(".docx")).toBe(true);
    expect(long.length).toBe(`files/${sha}-`.length + 100);
    expect(packageFilePath(sha, "   ")).toBe(`files/${sha}-file`);
    // Quality B-5: a cut never splits a character, and no name ends in a dot or a space, which
    // Windows strips on extraction, so the extracted name is the manifest's path.
    const astral = packageFilePath(sha, `${"a".repeat(95)}\u{1F600}${"b".repeat(10)}.pdf`);
    expect(Buffer.from(astral, "utf8").toString("utf8")).toBe(astral);
    expect(astral).toBe(`files/${sha}-${"a".repeat(95)}\u{1F600}.pdf`);
    expect(packageFilePath(sha, "Report.")).toBe(`files/${sha}-Report`);
    expect(packageFilePath(sha, "Report . ")).toBe(`files/${sha}-Report`);
    expect(packageFilePath(sha, `${"x".repeat(94)} .${"y".repeat(20)}.pdf`)).toBe(
      `files/${sha}-${"x".repeat(94)}.pdf`,
    );
  });

  /** A cited file of these bytes, and a ZIP written to memory that streams it in from a storage of them. */
  const cite = (data: Uint8Array, path: string, contentType: string) => ({
    fileId: path,
    sha256: sha256Hex(data),
    sizeBytes: data.byteLength,
    path,
    contentType,
  });
  const zipOf = async (
    files: { file: PackageFile; stored: Uint8Array | null }[],
    reads: string[] = [],
  ) => {
    const chunks: Uint8Array[] = [];
    const zip = zipWriter(async (c) => void chunks.push(c), { modifiedAt: new Date(0) });
    const storage = {
      read: async (key: string) => {
        reads.push(key);
        const data = files.find((f) => f.file.fileId === key)?.stored;
        return data ? new Blob([data]).stream() : null;
      },
    };
    await addCitedFiles(
      zip,
      storage,
      files.map((f) => f.file),
      (id) => id,
    );
    await zip.finish();
    return zipEntries(Buffer.concat(chunks));
  };

  it("deflates a PDF and text, and stores a JPEG untried and bytes the trial finds do not shrink, reading each twice", async () => {
    const pdf = new Uint8Array(Buffer.from("%PDF-1.7 stream ".repeat(10_000)));
    const text = new Uint8Array(Buffer.from("Quote for 40 chairs. ".repeat(10_000)));
    const jpeg = new Uint8Array(randomBytes(200 * 1024));
    const noise = new Uint8Array(randomBytes(200 * 1024));
    const files = [
      cite(pdf, "files/a-quote.pdf", "application/pdf"),
      cite(text, "files/b-note.txt", "text/plain"),
      cite(jpeg, "files/c-photo", "image/jpeg"),
      cite(noise, "files/d-scan.bin", "application/octet-stream"),
    ];
    const reads: string[] = [];
    const entries = await zipOf(
      files.map((file, i) => ({ file, stored: [pdf, text, jpeg, noise][i] ?? null })),
      reads,
    );
    // Each is read twice, measured with the trial's bytes kept, then written (diff review).
    expect(reads).toEqual(files.flatMap((f) => [f.fileId, f.fileId]));
    expect(entries.map((e) => [e.path, e.method])).toEqual([
      ["files/a-quote.pdf", 8],
      ["files/b-note.txt", 8],
      ["files/c-photo", 0],
      ["files/d-scan.bin", 0],
    ]);
    expect(entries.map((e) => sha256Hex(e.data))).toEqual(files.map((f) => f.sha256));
  });

  it("refuses bytes that are missing or not the ones recorded, deflated or stored", async () => {
    // Covering: main refused these too, reading each file whole first.
    const text = new TextEncoder().encode("the quote ".repeat(100));
    const noise = new Uint8Array(randomBytes(1024));
    const changed = (data: Uint8Array) => new Uint8Array(data.map((b, i) => (i === 0 ? b ^ 1 : b)));
    const deflated = cite(text, "files/x.txt", "text/plain");
    const stored = cite(noise, "files/y.bin", "application/octet-stream");
    await expect(zipOf([{ file: deflated, stored: null }])).rejects.toThrow(/missing/);
    await expect(zipOf([{ file: deflated, stored: changed(text) }])).rejects.toThrow(
      /do not match/,
    );
    await expect(zipOf([{ file: stored, stored: changed(noise) }])).rejects.toThrow(/do not match/);
    expect((await zipOf([{ file: deflated, stored: text }]))[0]?.data).toEqual(text);
  });
});
