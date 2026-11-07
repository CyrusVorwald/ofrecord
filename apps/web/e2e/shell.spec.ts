import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, openPalette, openSidebar, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

test("an unsigned visit is sent to sign-in", async ({ page }) => {
  // The production process answers the page request itself.
  const first = await page.request.get("/projects/purchasing/cases", {
    headers: { accept: "text/html" },
    maxRedirects: 0,
  });
  expect(first.status()).toBe(302);
  expect(first.headers().location).toBe("/auth/sign-in?return_to=%2Fprojects%2Fpurchasing%2Fcases");
  await page.goto("/projects/purchasing/cases");
  await expect(page.locator("#kc-form-login")).toBeVisible();
});

test("the shell lists the project's cases and opens one", async ({ page, signedIn }) => {
  const requester = await signedIn("requester");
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
});

test("sign out ends the session", async ({ page, signedIn }) => {
  const reviewer = await signedIn("reviewer");
  await page.goto("/projects/purchasing/cases");
  await openSidebar(page);
  await page.getByRole("button", { name: new RegExp(reviewer.memberEmail) }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  // The server ends the session and sends the browser through the identity provider's sign-out,
  // back to the app's page that says so, and Sign in again goes to sign in.
  await expect(page).toHaveURL(/\/auth\/signed-out$/);
  await expect(page.getByRole("heading", { name: "You have signed out" })).toBeVisible();
  await page.getByRole("link", { name: "Sign in again" }).click();
  await expect(page.locator("#kc-form-login")).toBeVisible();
  expect((await reviewer.ctx.get("/api/v1/whoami")).status()).toBe(401);
  expect((await page.request.get("/api/v1/whoami")).status()).toBe(401);
});

test.describe("with the system set to dark", () => {
  test.use({ colorScheme: "dark" });

  test("the app follows the system's dark setting, and its changes", async ({ page, signedIn }) => {
    await signedIn("requester");
    const background = () =>
      page.evaluate(() => {
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("No canvas.");
        context.fillStyle = getComputedStyle(document.body).backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0] ?? 255;
      });
    await page.goto("/work");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    expect(await background()).toBeLessThan(60);
    await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
    // The script leaves no names behind, whatever it calls them: run alone on a bare page of the
    // same origin, it adds nothing to the global object, and run again it declares nothing twice.
    // Read as the server sent it: once run, the script takes itself off the page.
    const served = await (await page.request.get("/work")).text();
    const script = /<script[^>]*>([^<]*prefers-color-scheme[^<]*)<\/script>/.exec(served)?.[1];
    expect(script, "the page's theme script").toBeTruthy();
    const bare = await page.context().newPage();
    const errors: string[] = [];
    bare.on("pageerror", (error) => errors.push(error.message));
    await bare.goto("/healthz");
    const names = () => bare.evaluate(() => Object.getOwnPropertyNames(window));
    const before = await names();
    for (let i = 0; i < 2; i++) await bare.addScriptTag({ content: script ?? "" });
    expect((await names()).filter((n) => !before.includes(n))).toEqual([]);
    expect(errors).toEqual([]);
    await bare.close();
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    expect(await background()).toBeGreaterThan(200);
  });
});

test("a project address the reader cannot see keeps the shell, a way back, and passes axe", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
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
    await expect(main.getByRole("link", { name: "Back to inbox" })).toBeVisible();
    await expectNoAxeViolations(page);
  }
});

test("signed in, an unknown address is Not found in the shell, once", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  for (const path of [
    `/no-such-page-${marker()}`,
    "/projects/purchasing/zzz",
    "/projects/nope/cases",
  ]) {
    const answer = await page.goto(path);
    // An address no route serves is answered 404; one under a Project, where the browser renders.
    if (path.startsWith("/no-such-page")) expect(answer?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    await expect(page).toHaveTitle("Not found");
    await expect(page.locator("main#main")).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Skip to main content" })).toHaveCount(1);
    await openSidebar(page);
    await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(1);
    if (phone(page)) await page.keyboard.press("Escape");
  }
  await page.getByRole("link", { name: "Back to inbox" }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeAttached();
});

test("under a coarse pointer the sidebar's places and menus take the touch size", {
  tag: ["@phone", "@touch"],
}, async ({ page, signedIn }) => {
  // The touch size keys to the pointer: a phone's sheet and a tablet's sidebar alike (PH-3).
  const admin = await signedIn("admin");
  await page.goto("/projects/purchasing/cases");
  await openSidebar(page);
  const sheet = page.locator(phone(page) ? "[data-mobile=true]" : "[data-slot=sidebar]");
  // Each Project's group and each of its places, as the switcher's items were.
  const projects = sheet.getByRole("list", { name: "Projects" });
  await expect(projects.getByRole("link", { name: "Cases" }).first()).toBeVisible();
  for (const control of [
    ...(await projects.getByRole("button").all()),
    ...(await projects.getByRole("link").all()),
  ]) {
    expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await sheet.locator('[data-sidebar="header"] button[aria-haspopup="menu"]').click();
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeVisible();
  for (const item of await items.all()) {
    expect((await item.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
  await sheet.getByRole("button", { name: new RegExp(admin.memberEmail) }).click();
  const signOut = page.getByRole("menuitem", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  expect((await signOut.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
});

test("on a phone a place chosen in the sheet puts focus on the page, and Close on the toggle", {
  tag: "@phone",
}, async ({ page, signedIn }) => {
  // The sheet is a phone's.
  const admin = await signedIn("admin");
  const name = `Elsewhere ${marker()}`;
  const { slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await page.goto("/work");
    const toggle = page.getByRole("button", { name: "Toggle sidebar" });
    const sheet = page.locator("[data-mobile=true]");
    await toggle.click();
    await sheet.getByRole("link", { name: "Cases" }).first().press("Enter");
    await expect(page).toHaveURL(/\/projects\/purchasing\/cases/);
    await expect(page.locator("#main")).toBeFocused();

    // Another Project's cases, from its group in the sheet.
    await toggle.click();
    await sheet.getByRole("button", { name }).click();
    const group = sheet.getByRole("listitem").filter({ has: page.getByRole("button", { name }) });
    await group.getByRole("link", { name: "Cases" }).press("Enter");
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
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await openSidebar(page);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Cases" })
    .press("Enter");
  await expect(page).toHaveURL(/\/cases/);
  await expect(page.locator("body")).not.toBeFocused();
});

test("offline, Sign out is held with its reason and what this browser keeps stays", async ({
  page,
  signedIn,
}) => {
  const requester = await signedIn("requester");
  // A key of the reader's own, which every read of their session keeps; the marker, in the scope's
  // place, makes it one the app itself never writes.
  const me = await api(requester.ctx).get<{ organization: { id: string }; actor: { id: string } }>(
    "/api/v1/whoami",
  );
  const key = `ofrecord.shell.folded:${me.organization.id}:${me.actor.id}:${marker()}`;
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
    // Listed with why, and Enter on it signs nothing out.
    const item = page.getByRole("option", { name: /^Sign out/ });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toContainText("You are offline. Changes need a connection.");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.context().setOffline(false);
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe("{}");
    expect(page.url()).toMatch(/\/work$/);
  } finally {
    await page.context().setOffline(false);
  }
});
