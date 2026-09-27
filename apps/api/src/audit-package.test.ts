import { bannedPattern, findBannedWord } from "@ofrecord/glossary";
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
const TITLES = SECTION_TITLES.map((title, i) => `${i + 1}. ${title}`);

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
      file_id: string;
      package_hash: string;
      download_url: string | null;
    };
    expect(row.status).toBe("ready");
    expect(row.download_url).toBeTruthy();
    // The harness's own storage holds what its worker wrote, and signs a link that names the key.
    const inHarness = await t.harness.run<{ download_url: string }>("get-audit-package", "admin", {
      project_id: s.projectId,
      audit_package_id: id,
    });
    const key = new URL(inHarness.download_url).pathname.replace(/^\/+/, "");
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
      expect([...files.keys()]).toEqual(["manifest.json", "package.json", "package.pdf"]);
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
      expect(uuidsIn(text)).toEqual([]);
      pages.forEach((page, i) => {
        expect(page.replace(/\s+/g, "")).toContain(`Package${manifest.package_hash}`);
        expect(page).toContain(`Page ${i + 1} of ${pages.length}`);
        expect(page).toContain(`Case ${s.caseNumber}`);
      });
      expect(text).toContain("Security review added by Avery Admin");
      expect(text).toContain("[deleted by author at");
      for (const size of await pdfPageSizes(pdf)) {
        expect(Math.round(size.width)).toBe(612);
        expect(Math.round(size.height)).toBe(792);
      }
      expect(findBannedWord(text, bannedPattern())).toBeNull();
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
