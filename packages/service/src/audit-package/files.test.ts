import type { AuditBundle } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../hash.ts";
import { packageFilePath, planPackageFiles, readPackageFiles } from "./files.ts";
import { validZipPath } from "./zip.ts";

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
  it("takes each distinct file once, in evidence order, until the limit, and leaves out every later one", () => {
    const bundle = bundleCiting([
      [
        { sha: 1, size: 40 },
        { sha: 2, size: 50 },
        { sha: 1, size: 40 },
      ],
      [
        { sha: 3, size: 20 },
        { sha: 4, size: 5 },
      ],
    ]);
    const plan = planPackageFiles(bundle, { include: true, limitBytes: 100 });
    // 1 and 2 fit (90); 3 would pass 100, so it and 4, which would fit, are both left out.
    expect(plan.files.map((f) => f.sha256)).toEqual([hash(1), hash(2)]);
    expect(plan.leftOut).toEqual([
      { sha256: hash(3), size_bytes: 20 },
      { sha256: hash(4), size_bytes: 5 },
    ]);
    expect(documentsOf(plan.bundle).map((d) => [d.bytes_included, d.bytes_left_out])).toEqual([
      [true, null],
      [true, null],
      [true, null],
      [false, "over_limit"],
      [false, "over_limit"],
    ]);
    expect(documentsOf(plan.bundle)[0]?.bytes_path).toBe(`files/${hash(1)}-Doc 1.txt`);
  });

  it("holds none when asked for none", () => {
    const plan = planPackageFiles(bundleCiting([[{ sha: 1, size: 1 }]]), { include: false });
    expect(plan.files).toEqual([]);
    expect(plan.leftOut).toEqual([]);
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

  it("refuses bytes that are missing or not the ones recorded", async () => {
    const bytes = new TextEncoder().encode("the quote");
    const file = {
      fileId: "f1",
      sha256: sha256Hex(bytes),
      sizeBytes: bytes.byteLength,
      path: "files/x",
      contentType: "text/plain",
    };
    const storage = (data: Uint8Array | null) => ({
      read: async () => (data ? new Blob([data]).stream() : null),
    });
    const [entry] = await readPackageFiles(storage(bytes), [file], (id) => `org/${id}`);
    expect(Buffer.from(entry?.data ?? []).toString()).toBe("the quote");
    await expect(readPackageFiles(storage(null), [file], (id) => id)).rejects.toThrow(/missing/);
    await expect(
      readPackageFiles(storage(new TextEncoder().encode("changed")), [file], (id) => id),
    ).rejects.toThrow(/do not match/);
  });
});
