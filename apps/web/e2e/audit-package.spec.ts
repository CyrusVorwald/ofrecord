import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

// Generating a case's audit package from its History tab, against the running app, whose worker
// renders the PDF with Chromium.

async function axe(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  return scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
}

/** Long enough for a render that waits its turn behind the other tests' packages. */
const READY_MS = 120_000;

test("an admin generates a package, it turns ready with no reload, and a contributor downloads it", async ({
  page,
  person,
  playwright,
  baseURL,
}) => {
  test.setTimeout(READY_MS + 60_000);
  const requester = await person("requester");
  const started = await startPurchase({ requester: requester.ctx, marker: marker() });
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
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

  const download = row.getByRole("button", { name: /^Download the package as of .* UTC$/ });
  await expect(download).toBeVisible({ timeout: READY_MS });
  test.info().annotations.push({ type: "ready after", description: `${Date.now() - asked} ms` });
  expect(navigations).toBe(0);
  await expect(section.getByRole("status")).toHaveText("The audit package is ready to download.");
  await expect(row.getByText(/^[0-9a-f]{64}$/)).toBeVisible();
  expect(await axe(page)).toEqual([]);

  const saved = page.waitForEvent("download");
  await download.click();
  expect((await saved).suggestedFilename()).toMatch(
    new RegExp(`^case-${started.caseNumber}-audit-\\d{4}-\\d{2}-\\d{2}-\\d{6}\\.zip$`),
  );
  await admin.ctx.dispose();

  // A contributor may not generate one, but reads the list and downloads.
  const contributor = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  await page.goto(casePage);
  await expect(section.getByRole("button", { name: /^Download/ })).toBeVisible();
  await expect(section.getByRole("button", { name: /Generate/ })).toHaveCount(0);
  const again = page.waitForEvent("download");
  await section.getByRole("button", { name: /^Download/ }).click();
  expect((await again).suggestedFilename()).toMatch(/\.zip$/);
  expect(await axe(page)).toEqual([]);
  await contributor.ctx.dispose();
});

test("the palette's Audit package leaves focus on Generate, in view, once the history has loaded", async ({
  page,
  atApproval,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "Go to" }).click();
  } else {
    await page.keyboard.press("ControlOrMeta+k");
  }
  await page.getByRole("combobox", { name: "Go to" }).fill("audit");
  await page.getByRole("option", { name: "Audit package" }).click();
  const generate = page.getByRole("button", { name: "Generate audit package" });
  await expect(generate).toBeFocused();
  await expect(page.getByRole("button", { name: "Identifiers" }).first()).toBeVisible();
  await expect(generate).toBeFocused();
  await expect(generate).toBeInViewport();
  await admin.ctx.dispose();
});
