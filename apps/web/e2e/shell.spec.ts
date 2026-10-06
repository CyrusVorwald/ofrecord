import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openPalette, openSidebar, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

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
    playwright,
    baseURL,
  }) => {
    const person = await signedInPage(
      { playwright, page, baseURL: baseURL as string },
      "requester",
    );
    const background = () =>
      page.evaluate(() => {
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("No canvas.");
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0] ?? 255;
      });
    try {
      await page.goto("/work");
      await expect(page.locator("html")).toHaveClass(/\bdark\b/);
      expect(await background()).toBeLessThan(60);
      await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
      // The script leaves no names behind.
      expect(await page.evaluate("[typeof m, typeof s]")).toEqual(["undefined", "undefined"]);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      expect(await background()).toBeGreaterThan(200);
    } finally {
      await person.ctx.dispose();
    }
  });
});

test("a project address the reader cannot see keeps the shell, a way back, and passes axe", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    const nowhere = `no-such-project-${marker()}`;
    for (const path of [
      `/projects/${nowhere}/cases`,
      `/projects/${nowhere}/cases/new`,
      `/projects/${nowhere}/processes/x/edit`,
    ]) {
      await page.goto(path);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
      await expect(main).toHaveCount(1);
      await openSidebar(page);
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(main.getByRole("link", { name: "Back to my work" })).toBeVisible();
      expect(await axe(page)).toEqual([]);
    }
  } finally {
    await requester.ctx.dispose();
  }
});

test("signed in, an unknown address offers the way to My work", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    const answer = await page.goto(`/no-such-page-${marker()}`);
    expect(answer?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    await page.getByRole("link", { name: "Go to my work" }).click();
    await expect(page).toHaveURL(/\/work$/);
    await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  } finally {
    await requester.ctx.dispose();
  }
});

test("on a phone the sheet's menus take the touch size", async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "The touch size is a phone's.");
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  // A second open project puts the switcher in the sheet.
  const { slug } = await projectWithTemplate(admin.ctx, `Touch ${marker()}`);
  try {
    await page.goto("/projects/purchasing/cases");
    await openSidebar(page);
    const sheet = page.locator("[data-mobile=true]");
    await sheet.getByRole("button", { name: "Purchasing" }).click();
    const projects = page.getByRole("menuitemradio");
    await expect(projects.first()).toBeVisible();
    for (const item of await projects.all()) {
      expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press("Escape");
    await sheet.getByRole("button", { name: new RegExp(admin.memberEmail) }).click();
    const signOut = page.getByRole("menuitem", { name: "Sign out" });
    await expect(signOut).toBeVisible();
    expect((await signOut.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("on a phone a place chosen in the sheet puts focus on the page, and Close on the toggle", async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "The sheet is a phone's.");
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const name = `Elsewhere ${marker()}`;
  const { slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await page.goto("/work");
    const toggle = page.getByRole("button", { name: "Toggle sidebar" });
    const sheet = page.locator("[data-mobile=true]");
    await toggle.click();
    await sheet.getByRole("link", { name: "Cases" }).press("Enter");
    await expect(page).toHaveURL(/\/projects\/purchasing\/cases/);
    await expect(page.locator("#main")).toBeFocused();

    await toggle.click();
    await sheet.getByRole("button", { name: "Purchasing" }).click();
    await page.getByRole("menuitemradio", { name }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases`));
    await expect(page.locator("#main")).toBeFocused();

    await toggle.click();
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(toggle).toBeFocused();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a navigation from the sidebar leaves focus on the page, not its body", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    await page.goto("/work");
    await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Cases" })
      .press("Enter");
    await expect(page).toHaveURL(/\/cases/);
    await expect
      .poll(() => page.evaluate(() => document.activeElement !== document.body))
      .toBe(true);
  } finally {
    await requester.ctx.dispose();
  }
});

test("offline, Sign out is held with its reason and the drafts stay", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  const key = `ofrecord:draft:process:org:actor:${marker()}`;
  try {
    await page.goto("/work");
    await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
    await page.evaluate((k) => localStorage.setItem(k, "{}"), key);
    await page.context().setOffline(true);
    await openSidebar(page);
    await page.getByRole("button", { name: new RegExp(requester.memberEmail) }).click();
    const signOut = page.getByRole("menuitem", { name: "Sign out" });
    await expect(signOut).toHaveAttribute("aria-disabled", "true");
    await expect(signOut).toHaveAccessibleDescription(
      "You are offline. Changes need a connection.",
    );
    await signOut.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    if (phone(page)) await page.keyboard.press("Escape");
    const field = await openPalette(page);
    await field.fill("sign");
    await expect(page.getByRole("option", { name: "Sign out" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.context().setOffline(false);
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe("{}");
    expect(page.url()).toMatch(/\/work$/);
  } finally {
    await page.context().setOffline(false);
    await requester.ctx.dispose();
  }
});
