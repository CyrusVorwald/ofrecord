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
    // The run's own case alone, as the server finds it by its title.
    await page.goto(`/projects/purchasing/cases?q=${run}`);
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

test("the dark mode script leaves no names behind", async ({ page, playwright, baseURL }) => {
  const person = await signedInPage({ playwright, page, baseURL: baseURL as string }, "requester");
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  expect(await page.evaluate("[typeof m, typeof s]")).toEqual(["undefined", "undefined"]);
  await person.ctx.dispose();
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

test.describe("with the system set to dark", () => {
  test.use({ colorScheme: "dark" });

  test("the app follows the system's dark setting, and its changes", async ({
    page,
    atApproval,
  }) => {
    const background = () =>
      page.evaluate(() => {
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("No canvas.");
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0] ?? 255;
      });
    await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    expect(await background()).toBeLessThan(60);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    expect(await background()).toBeGreaterThan(200);
  });
});
