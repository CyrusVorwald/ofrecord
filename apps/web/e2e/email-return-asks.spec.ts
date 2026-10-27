import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker as runMarker, test } from "./support/fixtures.ts";
import { emailedLink } from "./support/mailpit.ts";
import { decideBar, scanStatic } from "./support/page.ts";
import { driveToApproval } from "./support/purchase.ts";

/**
 * A Return's asks named by hand from the emailed page (docs/assisted-submission.md, Return asks):
 * on a phone with JavaScript off, the approver ticks what the requester must fix under the reason
 * and returns; the requester's case reads each ask as still to do, named by the approver. Runs in
 * the phone-no-js project only.
 */
const approverAddress = "approver@example.com";
const legend = "Asks";

test("an approver names what a return asks for from the emailed page with JavaScript off", async ({
  page,
  browser,
  person,
  origin,
}) => {
  test.setTimeout(120_000);
  const mailpitUrl = requireService("MAILPIT_URL");
  test.skip(!mailpitUrl, "MAILPIT_URL is not set, so there is no inbox to read the email from.");
  const inbox = mailpitUrl as string;
  const marker = runMarker();
  const requester = await person("requester");
  const reviewer = await person("reviewer");
  // One sign-in makes the invited approver an active Member who can be assigned.
  await person("approver");
  const driven = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker,
    baseURL: origin,
  });

  const { link, secretPath } = await test.step("find the approver's email in Mailpit", () =>
    emailedLink(inbox, approverAddress, marker, "approver"));
  const form = page.locator(`form[action="${secretPath}/decide#problems"]`);
  const asks = form.getByRole("group", { name: legend });

  const fold = page.getByText("If you send it back: what must they fix?", { exact: true });
  const fields = page.getByText(/^Change a field \(\d+\)$/);

  await test.step("approving needs no scroll past the asks: the fold comes before the reason, and Tab goes from the reason straight to the Outcomes, with no box between (outside O24)", async () => {
    expect(page.viewportSize()?.width).toBe(390);
    expect((await page.goto(link))?.status()).toBe(200);
    await expect(asks).toBeHidden();
    await form.getByLabel("Reason").focus();
    const order: string[] = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Tab");
      order.push(
        await page.evaluate(() => {
          const e = document.activeElement;
          return `${e?.tagName}:${e?.getAttribute("value") ?? e?.textContent?.trim() ?? ""}`;
        }),
      );
    }
    // The reason sits right above the bar: its line, a link up to the conditions while one is not
    // met, then the Outcomes. No field between, the fold and the comment box least of all.
    expect(order).not.toContain("SUMMARY:If you send it back: what must they fix?");
    const foldAt = await page.locator("summary", { hasText: "If you send it back" }).boundingBox();
    const reasonAt = await form.getByLabel("Reason").boundingBox();
    expect(foldAt?.y ?? 0, "the fold sits above the reason").toBeLessThan(reasonAt?.y ?? 0);
    // Focus is never under the bar held at the foot of the screen (WCAG 2.4.11): the bar is no
    // taller than the page's bottom scroll padding, and the last field above it stops above it.
    const bar = page.locator("div.sticky");
    const padding = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom),
    );
    const barBox = await bar.boundingBox();
    expect(barBox?.height ?? 0, "the bar's height").toBeLessThanOrEqual(padding);
    await page.goto(link);
    await form.getByLabel("Reason").focus();
    const reason = await form.getByLabel("Reason").boundingBox();
    const barNow = await bar.boundingBox();
    expect(
      (reason?.y ?? 0) + (reason?.height ?? 0),
      "the focused reason ends above the bar",
    ).toBeLessThanOrEqual(barNow?.y ?? 0);
    expect(order.filter((o) => /^(TEXTAREA|INPUT)/.test(o))).toEqual([]);
    expect(order.filter((o) => o.startsWith("BUTTON:"))).toEqual([
      "BUTTON:Approve",
      "BUTTON:Return",
      "BUTTON:Reject",
    ]);
  });

  await test.step("opened, the asks stand above the reason, a box per thing, each 44 px tall, the fields folded again", async () => {
    await fold.click();
    await expect(asks).toBeVisible();
    await fields.click();
    for (const text of ["Replace the quote.", "Change Vendor."])
      await expect(asks.getByRole("checkbox", { name: text, exact: true })).not.toBeChecked();
    for (const box of await asks.getByRole("checkbox").all()) {
      const row = await box.locator("xpath=..").boundingBox();
      expect(row?.height, "an ask's row height").toBeGreaterThanOrEqual(44);
      expect((row?.x ?? 0) + (row?.width ?? 0)).toBeLessThanOrEqual(390);
    }
    await scanStatic(browser, await page.content());
  });

  await test.step("tick two, Enter on a box submitting nothing, give the reason, and return", async () => {
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
    });
    await asks.getByRole("checkbox", { name: "Replace the quote.", exact: true }).check();
    await asks.getByRole("checkbox", { name: "Replace the quote.", exact: true }).press("Enter");
    await asks.getByRole("checkbox", { name: "Change Vendor.", exact: true }).check();
    await form.getByLabel("Reason").fill(`The quote is not signed ${marker}.`);
    const [answer] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/decide`,
      ),
      decideBar(page).getByRole("button", { name: "Return", exact: true }).click(),
    ]);
    expect(answer.status()).toBe(303);
    await expect(page.getByRole("status")).toContainText("Decision recorded");
    expect(posts, "the one post is the return's").toEqual([`${secretPath}/decide`]);
  });

  await test.step("the requester reads each ask, named by the approver", async () => {
    const detail = await api(requester.ctx).get<CaseDetail>(driven.casePath);
    const [returned] = Object.values(detail.returned_asks);
    expect(returned?.lead).toBe("Ada Approver sent this back and asked for 2 things.");
    expect(returned?.asks.map((a) => [a.origin, a.sentence])).toEqual([
      ["named", "Still to do: Replace the quote."],
      ["named", "Still to do: Change Vendor."],
    ]);
  });
});
