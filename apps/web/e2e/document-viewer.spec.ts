import { readFileSync } from "node:fs";
import type { Page, Request } from "@playwright/test";
import { expect, test } from "./support/fixtures.ts";
import { addFile } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";

// Evidence read in the page: a PDF drawn by PDFium from the app's own files, beside the decision.

declare global {
  interface Window {
    __policyViolations?: string[];
  }
}

/** A real quote of three pages, printed by Chromium, whose text selects and searches. */
const quotePdf = readFileSync(new URL("../src/testing/quote.pdf", import.meta.url));

const casePage = (caseId: string, search: string) =>
  `/projects/purchasing/cases/${caseId}?${search}`;
/** PDFium itself; Vite's development server also answers `pdfium.wasm?import&url`, a module. */
const isWasm = (url: string) => {
  const { pathname, search } = new URL(url);
  return pathname.endsWith(".wasm") && search === "";
};
const isViewer = (url: string) => /pdf-viewer/.test(url) || isWasm(url);

async function addQuote(
  requester: SignedIn,
  baseURL: string,
  driven: { projectId: string; caseId: string },
  name: string,
) {
  await addFile({
    requester: requester.ctx,
    baseURL,
    projectId: driven.projectId,
    casePath: `/api/v1/projects/${driven.projectId}/cases/${driven.caseId}`,
    type: "quote",
    name,
    fileName: "northwind-quote.pdf",
    contentType: "application/pdf",
    bytes: quotePdf,
  });
}

/** Watches what the page asks for, says in the console, and has refused by its policy. */
async function watch(page: Page) {
  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.addInitScript(() => {
    window.__policyViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policyViolations?.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return { requests, consoleErrors };
}

test("a PDF opens beside the decision", async ({ page, atApproval, person, baseURL, isMobile }) => {
  const name = `Northwind quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  const { requests, consoleErrors } = await watch(page);
  const origin = new URL(baseURL as string).origin;

  // Nothing of the viewer loads until a document opens.
  await page.goto(casePage(atApproval.caseId, "requirement=approval"));
  const opener = page.getByRole("link", { name, exact: true });
  await expect(opener).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(requests.map((r) => r.url()).filter(isViewer)).toEqual([]);

  await opener.click();
  await expect(page).toHaveURL(/file=/);
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("heading", { name })).toBeFocused();
  const firstPage = viewer.getByRole("img", { name: "Page 1" });
  await expect(firstPage.locator("img").first()).toBeVisible();
  const box = await firstPage.locator("img").first().boundingBox();
  expect(box?.width).toBeGreaterThan(100);
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  if (isMobile) {
    await expect(viewer.getByRole("button", { name: "Decide on Approval" })).toBeVisible();
  } else {
    // The decision stays beside the document, and the sidebar folds away.
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(viewer.getByRole("textbox", { name: "Page" })).toHaveValue("1");
  }

  // Escape closes the zoom menu, not the viewer.
  await viewer.getByRole("button", { name: /^Zoom, / }).click();
  await expect(page.getByRole("menuitem", { name: "Fit width" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(viewer).toBeVisible();

  // Its words, as the text alternative, and back to the pages.
  await viewer.getByRole("button", { name: "Text" }).click();
  await expect(viewer.getByRole("region", { name: /^Text of/ })).toContainText("Docking station");
  await viewer.getByRole("button", { name: "Pages" }).click();
  await expect(firstPage).toBeVisible();

  const download = page.waitForEvent("download");
  await viewer.getByRole("button", { name: "Download", exact: true }).click();
  // Named as the file was first stored, which an identical upload shares.
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);

  // "/" opens the search, which finds a word and goes to it.
  await viewer.getByRole("heading", { name }).focus();
  await page.keyboard.press("/");
  const field = viewer.getByRole("searchbox", { name: "Search in the document" });
  await expect(field).toBeFocused();
  await field.fill("batteries");
  await expect(viewer.getByText("1 of 1").first()).toBeVisible();
  if (!isMobile) await expect(viewer.getByRole("textbox", { name: "Page" })).toHaveValue("2");

  // Escape clears the search, then closes it, then closes the document, and focus goes back.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page).not.toHaveURL(/file=/);
  await expect(opener).toBeFocused();
  if (!isMobile) await expect(sidebar).toHaveAttribute("data-state", "expanded");

  // Back opens it again, and Escape just after a zoom is chosen closes it.
  await page.goBack();
  await expect(page).toHaveURL(/file=/);
  await expect(viewer.getByRole("img", { name: "Page 1" }).locator("img").first()).toBeVisible();
  await viewer.getByRole("button", { name: /^Zoom, / }).click();
  await page.getByRole("menuitem", { name: "Fit page" }).click();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  if (isMobile) {
    // One press from the document back to the decision.
    await page.goBack();
    await viewer.getByRole("button", { name: "Decide on Approval" }).click();
    await expect(viewer).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
  }

  // Nothing left the app's origin, PDFium came from its own build once for each opening, and
  // nothing was refused.
  const elsewhere = requests
    .map((r) => r.url())
    .filter((url) => !url.startsWith("blob:") && !url.startsWith("data:"))
    .filter((url) => new URL(url).origin !== origin);
  expect(elsewhere).toEqual([]);
  const wasm = requests.filter((r) => isWasm(r.url()));
  expect(wasm.length).toBeGreaterThan(0);
  for (const request of wasm) expect(new URL(request.url()).origin).toBe(origin);
  if (process.env.E2E_BASE_URL) {
    const encoding = (await wasm[0]?.response())?.headers()["content-encoding"];
    expect(["br", "gzip"]).toContain(encoding);
  }
  expect(await page.evaluate(() => window.__policyViolations ?? [])).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("a PDF whose engine cannot start says so at once, with a download", async ({
  page,
  atApproval,
  person,
  baseURL,
}) => {
  const name = `Stalled quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  await page.route(
    (url) => url.pathname.endsWith(".wasm") && url.search === "",
    (route) => route.fulfill({ status: 404, body: "Not found" }),
  );
  await page.goto(casePage(atApproval.caseId, "tab=evidence"));
  await page.getByRole("link", { name, exact: true }).click();
  const viewer = page.getByRole("region", { name });
  // No deadline is waited for: the worker's failed start ends the loading state.
  await expect(
    viewer.getByText("This file could not be shown here. Download it to read it."),
  ).toBeVisible({ timeout: 10_000 });
  await expect(viewer.getByRole("button", { name: "Download" })).toHaveCount(1);
});

test("with a document open, the session's end is said in view until a read succeeds", async ({
  page,
  atApproval,
  person,
  baseURL,
  isMobile,
}) => {
  const name = `Signed-out quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(casePage(atApproval.caseId, "tab=evidence"));
  await page.getByRole("link", { name, exact: true }).click();
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("heading", { name })).toBeFocused();
  const search = async (text: string) => {
    if (isMobile) await viewer.getByRole("button", { name: "Go to" }).click();
    else await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Go to" }).fill(text);
  };
  const notice = (isMobile ? viewer : page.locator("#main"))
    .getByText("Your session ended.")
    .filter({ visible: true });

  const cookies = await page.context().cookies();
  await page.context().clearCookies();
  await search("zzz");
  await expect(page.getByRole("alert").filter({ hasText: "Your session ended." })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeInViewport();

  await page.context().addCookies(cookies);
  await search("zzzz");
  await expect(page.getByText("Nothing matches.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Your session ended.")).toHaveCount(0);
});

test("the sidebar opened beside a document stays as J moves on, and folded it takes no focus", async ({
  page,
  atApproval,
  person,
  baseURL,
  isMobile,
}) => {
  test.skip(isMobile, "On a phone the sidebar is a sheet.");
  const requester = await person("requester");
  const [first, second] = [`First quote ${atApproval.run}`, `Second quote ${atApproval.run}`];
  await addQuote(requester, baseURL as string, atApproval, first);
  await addQuote(requester, baseURL as string, atApproval, second);
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(casePage(atApproval.caseId, "tab=evidence"));
  await page.getByRole("link", { name: first, exact: true }).click();
  await drawn(page, first);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");

  // Folded, none of its links takes focus from the keyboard.
  await page.getByRole("region", { name: first }).getByRole("heading", { name: first }).focus();
  for (let n = 0; n < 25; n++) {
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => document.activeElement?.closest('[data-slot="sidebar"]') ?? null),
    ).toBeNull();
  }

  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  const viewer = page.getByRole("region", { name: first });
  await viewer.getByRole("heading", { name: first }).focus();
  // J, or K where the first is the last document a decision cites, and back again.
  const last = await viewer.getByRole("button", { name: "Next document" }).isDisabled();
  await page.keyboard.press(last ? "k" : "j");
  await expect(viewer).toHaveCount(0);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.keyboard.press(last ? "j" : "k");
  await expect(viewer).toBeVisible();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
});

/** The first page drawn in the document open under `name`. */
const drawn = (page: Page, name: string) =>
  expect(
    page.getByRole("region", { name }).getByRole("img", { name: "Page 1" }).locator("img").first(),
  ).toBeVisible();

test("a reason typed is kept while a document opens, closes, and the window crosses 1280 px", async ({
  page,
  atApproval,
  person,
  baseURL,
}) => {
  const name = `Kept quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(casePage(atApproval.caseId, "requirement=approval"));
  const reason = page.getByRole("textbox", { name: "Reason" });
  await reason.fill("Checked against the quote.");

  // In one column the document takes the page and the decision waits, hidden, behind it.
  await page.getByRole("link", { name, exact: true }).click();
  await drawn(page, name);
  await expect(reason).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name })).toHaveCount(0);
  await expect(reason).toHaveValue("Checked against the quote.");

  await page.setViewportSize({ width: 1400, height: 800 });
  await page.getByRole("link", { name, exact: true }).click();
  await drawn(page, name);
  await expect(reason).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(reason).toBeHidden();
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect(reason).toHaveValue("Checked against the quote.");
});

test("an open document keeps its view and its engine across 768 px, and the sidebar comes back", async ({
  page,
  atApproval,
  person,
  baseURL,
}) => {
  const name = `Resized quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  const { requests } = await watch(page);
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto(casePage(atApproval.caseId, "tab=evidence"));
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.getByRole("link", { name, exact: true }).click();
  await drawn(page, name);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  const viewer = page.getByRole("region", { name });
  await viewer.getByRole("button", { name: "Text" }).click();
  await expect(viewer.getByRole("region", { name: /^Text of/ })).toBeVisible();
  const fetched = requests.filter((r) => isWasm(r.url())).length;

  for (const width of [700, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(viewer.getByRole("button", { name: "Text" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(viewer.getByRole("region", { name: /^Text of/ })).toBeVisible();
  }
  expect(requests.filter((r) => isWasm(r.url())).length).toBe(fetched);

  await viewer.getByRole("heading", { name }).focus();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
});

test("text selected on a page copies", async ({ page, context, atApproval, person, baseURL }) => {
  const name = `Copied quote ${atApproval.run}`;
  await addQuote(await person("requester"), baseURL as string, atApproval, name);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(casePage(atApproval.caseId, "tab=evidence"));
  await page.getByRole("link", { name, exact: true }).click();
  await drawn(page, name);
  const viewer = page.getByRole("region", { name });

  // The search's outline finds the words on the page; a drag across them selects them.
  await viewer.getByRole("button", { name: "Search" }).click();
  await viewer.getByRole("searchbox", { name: "Search in the document" }).fill("Docking station");
  const match = page.locator("[data-active-match]").first();
  await expect(match).toBeVisible();
  const box = await match.boundingBox();
  if (!box) throw new Error("The match has no box.");
  await viewer.getByRole("button", { name: "Close search" }).click();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+c");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("Docking station");
});
