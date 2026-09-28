import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

/** On a phone the sidebar is a sheet, opened from the page header. */
async function openSidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "Toggle sidebar" }).click();
  }
}

/** The case list shows this test's cases alone, so other workers' cases cannot move its rows. */
async function onlyCasesMarked(page: Page, run: string) {
  await page.route(/\/api\/v1\/projects\/[^/]+\/cases\?/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { items: { title: string }[] };
    await route.fulfill({
      response,
      json: { ...body, items: body.items.filter((item) => item.title.includes(run)) },
    });
  });
}

// A list read that other workers' events start can still be in flight as a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("an unsigned visit is sent to sign-in", async ({ page }) => {
  // The production process answers the page request itself; the Vite dev server serves the shell,
  // whose first read finds no session and sends the browser to sign in.
  if (process.env.E2E_BASE_URL) {
    const first = await page.request.get("/projects/purchasing/cases", {
      headers: { accept: "text/html" },
      maxRedirects: 0,
    });
    expect(first.status()).toBe(302);
    expect(first.headers().location).toBe(
      "/auth/sign-in?return_to=%2Fprojects%2Fpurchasing%2Fcases",
    );
  }
  await page.goto("/projects/purchasing/cases");
  await expect(page.locator("#kc-form-login")).toBeVisible();
});

test("the shell lists the project's cases and opens one", async ({ page, playwright, baseURL }) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    const run = marker();
    const started = await startPurchase({ requester: requester.ctx, marker: run });
    const detail = await api(requester.ctx).get<CaseDetail>(started.casePath);
    const requirement = detail.evaluation.requirements.find((r) => r.status !== "not_applicable");
    await onlyCasesMarked(page, run);

    await page.goto("/projects/purchasing/cases");
    const row = page.getByRole("link", { name: new RegExp(run) });
    await expect(row).toContainText(`Case ${started.caseNumber}`);
    await row.click();

    await expect(page).toHaveURL(`/projects/purchasing/cases/${started.caseId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(detail.title);
    await expect(
      page.getByText((requirement as { explanation: string }).explanation, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText(
      `Case ${started.caseNumber}`,
    );
  } finally {
    await requester.ctx.dispose();
  }
});

test("sign out ends the session", async ({ page, playwright, baseURL }) => {
  const reviewer = await signedInPage({ playwright, page, baseURL: baseURL as string }, "reviewer");
  try {
    await page.goto("/projects/purchasing/cases");
    await openSidebar(page);
    await page.getByRole("button", { name: new RegExp(reviewer.memberEmail) }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    // The server ends the session and sends the browser through the identity provider's sign-out,
    // back to the app, which sends it to sign in.
    await expect(page.locator("#kc-form-login")).toBeVisible();
    expect((await reviewer.ctx.get("/api/v1/whoami")).status()).toBe(401);
    expect((await page.request.get("/api/v1/whoami")).status()).toBe(401);
  } finally {
    await reviewer.ctx.dispose();
  }
});

test("arrow keys move through the case list and Enter opens a case", async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Keyboard movement is judged on the desktop.");
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    const run = marker();
    for (const n of [1, 2])
      await startPurchase({ requester: requester.ctx, marker: `${run}n${n}` });
    await onlyCasesMarked(page, run);
    await page.goto("/projects/purchasing/cases");
    const rows = page.getByRole("list", { name: "Cases" }).getByRole("link");
    await expect(rows).toHaveCount(2);
    // The list is one tab stop.
    await expect(rows.nth(0)).toHaveAttribute("tabindex", "0");
    await expect(rows.nth(1)).toHaveAttribute("tabindex", "-1");

    await rows.nth(0).focus();
    await page.keyboard.press("ArrowDown");
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press("k");
    await expect(rows.nth(0)).toBeFocused();
    await page.keyboard.press("j");
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(rows.nth(0)).toBeFocused();
    await page.keyboard.press("End");
    await expect(rows.nth(1)).toBeFocused();

    const href = (await rows.nth(1).getAttribute("href")) as string;
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(href);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  } finally {
    await requester.ctx.dispose();
  }
});
