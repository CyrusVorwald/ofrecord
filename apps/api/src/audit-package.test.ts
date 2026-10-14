import { pdfPageSizes, pdfTextOf, requireService } from "@ofrecord/ports/testing";
import { AuditBundle } from "@ofrecord/schemas";
import {
  type AuditScenario,
  auditScenario,
  expectCriterionTwo,
  readZip,
  SECTION_TITLES,
  uuidsIn,
} from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The Audit package through the API with the real PDF renderer (docs/audit-package.md): the
 * production process renders with Chromium, so this runs wherever `CHROMIUM_PATH` names a headless
 * shell, and fails in CI without one.
 */
const chromium = requireService("CHROMIUM_PATH");
const TIMEOUT = 120_000;
const TITLES = SECTION_TITLES.map((title, i) => `${i + 2}. ${title}`);

describe.skipIf(!hasDatabase() || !chromium)("the audit package with Chromium", () => {
  let t: TestApp;
  let s: AuditScenario;

  beforeAll(async () => {
    t = await testApp({ harnessClock: true, realPdf: true });
    s = await auditScenario(t.harness);
  }, TIMEOUT);
  afterAll(async () => {
    await t?.close();
  });

  /** Asks for a package through the API, runs the job, and answers the ZIP's files. */
  async function generate(): Promise<{ id: string; hash: string; files: Map<string, Uint8Array> }> {
    const base = `/api/v1/projects/${s.projectId}`;
    const asked = await t.app.request(`${base}/cases/${s.caseId}/audit-packages`, {
      method: "POST",
      headers: await t.headersFor("admin"),
      body: JSON.stringify({ formats: ["pdf"] }),
    });
    expect(asked.status).toBe(202);
    const { id } = (await asked.json()) as { id: string };
    await t.harness.drain();
    const read = await t.app.request(`${base}/audit-packages/${id}`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(read.status).toBe(200);
    const row = (await read.json()) as {
      status: string;
      package_hash: string;
      download_url: string | null;
    };
    expect(row.status).toBe("ready");
    // The API's link names the key the harness's worker wrote the package under.
    const key = new URL(row.download_url as string).pathname.replace(/^\/storage\//, "");
    const zip = t.harness.ports.storage.objects.get(key)?.bytes;
    if (!zip) throw new Error("The package is not in storage.");
    return {
      id,
      hash: row.package_hash,
      files: new Map(readZip(zip).map((e) => [e.path, e.data])),
    };
  }

  it(
    "renders every section, the package hash on every page, and no banned word",
    async () => {
      const { files, hash } = await generate();
      const paths = [...files.keys()];
      expect(paths.filter((p) => !p.startsWith("files/"))).toEqual([
        "manifest.json",
        "manifest.sig",
        "signing-key.pem",
        "package.json",
        "package.tsr",
        "package.html",
        "package.pdf",
      ]);
      // The cited files close the archive, and the PDF Chromium rendered carries the seal.
      expect(paths.filter((p) => p.startsWith("files/")).length).toBeGreaterThan(0);
      expect(Buffer.from(files.get("package.pdf") as Uint8Array).toString("latin1")).toContain(
        "/SubFilter /ETSI.CAdES.detached",
      );
      const pdf = files.get("package.pdf") as Uint8Array;
      expect(Buffer.from(pdf.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
      const manifest = JSON.parse(new TextDecoder().decode(files.get("manifest.json"))) as {
        package_hash: string;
      };
      // The row's package hash is package.json's, as every footer prints it.
      expect(hash).toBe(manifest.package_hash);
      const pages = (await pdfTextOf(pdf)).map((p) => p.replace(/\s+/g, " "));
      expect(pages.length).toBeGreaterThan(3);
      const text = pages.join(" ");
      for (const title of TITLES) expect(text).toContain(title);
      // Criterion 2 in the text Chromium laid out, section by section.
      const bundle = AuditBundle.parse(
        JSON.parse(new TextDecoder().decode(files.get("package.json"))),
      );
      expectCriterionTwo(bundle, text);
      // Only the Case id and the Decision ids are printed, each beside what it names.
      const [c] = bundle.cases;
      const printed = new Set([c?.id, ...(c?.decisions ?? []).map((d) => d.id)]);
      expect(uuidsIn(text).filter((id) => !printed.has(id))).toEqual([]);
      pages.forEach((page, i) => {
        expect(page.replace(/\s+/g, "")).toContain(`Packagehash${manifest.package_hash}`);
        expect(page).toContain(`Page ${i + 1} of ${pages.length}`);
        expect(page).toContain(`Case ${s.caseNumber} · Case id ${c?.id}`);
      });
      expect(text).toContain("Avery Admin added Security review");
      expect(text).toContain("Reply. [deleted at");
      for (const size of await pdfPageSizes(pdf)) {
        expect(Math.round(size.width)).toBe(612);
        expect(Math.round(size.height)).toBe(792);
      }
    },
    TIMEOUT,
  );

  it(
    "gives the same text layer when generated again at the same instant",
    async () => {
      const first = await generate();
      const second = await generate();
      expect(second.id).not.toBe(first.id);
      expect(await pdfTextOf(second.files.get("package.pdf") as Uint8Array)).toEqual(
        await pdfTextOf(first.files.get("package.pdf") as Uint8Array),
      );
      expect(new TextDecoder().decode(second.files.get("package.json"))).toBe(
        new TextDecoder().decode(first.files.get("package.json")),
      );
    },
    TIMEOUT,
  );
});
