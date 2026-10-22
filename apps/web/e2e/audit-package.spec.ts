import { createPublicKey, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import type { AuditBundle } from "@ofrecord/schemas";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openPalette } from "./support/page.ts";
import { startPurchase, submitDocuments } from "./support/purchase.ts";

// Generating a case's audit package from its History tab, against the running app, whose worker
// renders the PDF with Chromium.

/** One file of a ZIP, read through its central directory, as the package's writer lays it out. */
function zipEntry(zip: Buffer, path: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const offset = zip.readUInt32LE(at + 42);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === path) {
      const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
      const body = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(body) : body;
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`The package holds no ${path}.`);
}

/** Long enough for a render that waits its turn behind the other tests' packages. */
const READY_MS = 120_000;

test("an admin generates a package, it turns ready with no reload, and a contributor downloads it", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(READY_MS + 60_000);
  const requester = await person("requester");
  const run = marker();
  const started = await startPurchase({ requester: requester.ctx, marker: run });
  await submitDocuments({ requester: requester.ctx, marker: run, baseURL: origin, ...started });
  await signedIn("admin");
  const casePage = `/projects/purchasing/cases/${started.caseId}?tab=history`;

  await page.goto(casePage);
  const section = page.getByRole("region", { name: "Audit package" });
  await expect(
    section.getByText("No audit package has been generated for this case."),
  ).toBeVisible();
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });

  const asked = Date.now();
  await section.getByRole("button", { name: "Generate audit package" }).click();
  const row = section.getByRole("listitem");
  await expect(row.getByText("Generating")).toBeVisible();
  expect(await axe(page)).toEqual([]);

  const download = row.getByRole("button", {
    name: /^Download the package as of .*, \d{2}:\d{2}:\d{2} \S+$/,
  });
  await expect(download).toBeVisible({ timeout: READY_MS });
  test.info().annotations.push({ type: "ready after", description: `${Date.now() - asked} ms` });
  expect(navigations).toBe(0);
  await expect(section.getByRole("status")).toHaveText("The audit package is ready to download.");
  await expect(row.getByText(/^[0-9a-f]{64}$/)).toBeVisible();
  expect(await axe(page)).toEqual([]);

  const saved = page.waitForEvent("download");
  await download.click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(
    new RegExp(`^case-${started.caseNumber}-audit-\\d{4}-\\d{2}-\\d{2}-\\d{6}\\.zip$`),
  );
  // The package holds the PDF and the bundle, whose decisions say the channel each was made on.
  const zip = await readFile(await file.path());
  expect(zipEntry(zip, "package.pdf").byteLength).toBeGreaterThan(0);
  // Sealed (docs/audit-package.md, The seal): the deployment's key signed the manifest, as
  // OpenSSL would check it, and the PDF Chromium rendered is PDF/A-2b with a PAdES signature.
  const key = createPublicKey(zipEntry(zip, "signing-key.pem").toString("utf8"));
  expect(
    verify(
      "sha256",
      zipEntry(zip, "manifest.json"),
      { key, dsaEncoding: "der" },
      zipEntry(zip, "manifest.sig"),
    ),
  ).toBe(true);
  const pdf = zipEntry(zip, "package.pdf").toString("latin1");
  expect(pdf).toContain("/SubFilter /ETSI.CAdES.detached");
  expect(pdf).toContain("<pdfaid:part>2</pdfaid:part>");
  expect(pdf).toMatch(/\/Outlines \d+ 0 R/);
  const bundle = JSON.parse(zipEntry(zip, "package.json").toString("utf8")) as AuditBundle;
  const audited = bundle.cases[0];
  expect(audited?.id).toBe(started.caseId);
  expect(audited?.decisions.map((d) => [d.requirement_id, d.outcome, d.channel])).toEqual([
    ["documents", "Submit", "web"],
  ]);

  // A contributor may not generate one, but reads the list and downloads.
  await signedIn("requester");
  await page.goto(casePage);
  await expect(section.getByRole("button", { name: /^Download/ })).toBeVisible();
  await expect(section.getByRole("button", { name: /Generate/ })).toHaveCount(0);
  const again = page.waitForEvent("download");
  await section.getByRole("button", { name: /^Download/ }).click();
  expect((await again).suggestedFilename()).toMatch(/\.zip$/);
  expect(await axe(page)).toEqual([]);
});

test("the palette's Audit package leaves focus on Generate, in view, once the history has loaded", async ({
  page,
  atApproval,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await (await openPalette(page)).fill("audit");
  await page.getByRole("option", { name: "Audit package" }).click();
  const generate = page.getByRole("button", { name: "Generate audit package" });
  await expect(generate).toBeFocused();
  await expect(page.getByRole("button", { name: "Actions for this entry" }).first()).toBeAttached();
  await expect(generate).toBeFocused();
  await expect(generate).toBeInViewport();
});
