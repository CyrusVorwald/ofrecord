import { expect, marker, test } from "./support/fixtures.ts";
import { addToContext, expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";

// What is connected to a case from other apps (ADR 0016, section 1; ADR 0014, section 7), against
// the running app and the dev profile's pretend connectors: the requester pastes a Teams link and a
// mail's link, sees them grouped by app with who wrote them, the mail marked as written outside,
// is told a link no app recognizes, and removes one from the case through its row menu.

const fixtureUrl = (source: string, id: string) =>
  `https://context.ofrecord.test/${source}/${encodeURIComponent(id)}`;

test("links items from other apps to a case, grouped by app, and removes one", async ({
  page,
  person,
}) => {
  test.setTimeout(90_000);
  const requester = await person("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: marker() });
  await page.context().addCookies((await requester.ctx.storageState()).cookies);
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=context`);
  await expect(page.getByText(/Nothing is connected yet/)).toBeVisible();

  const paste = async (url: string) => {
    await addToContext(page, "Paste a link");
    await page.getByRole("textbox", { name: "Link to an item in a connected app" }).fill(url);
    await page.getByRole("button", { name: "Link", exact: true }).click();
  };
  await paste(fixtureUrl("teams", "19:procurement@thread.v2/1760000000001"));
  const teams = page.getByRole("region", { name: "Microsoft Teams" });
  await expect(teams).toContainText("Second quote for the records retention review");
  await paste(fixtureUrl("outlook", "AAMkAGI2TG93AAA="));
  const outlook = page.getByRole("region", { name: "Outlook" });
  await expect(outlook).toContainText(/outside/);
  await expect(page.getByRole("tab", { name: /Context\s*2/ })).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Second quote for the records retention review/ }),
  ).toHaveAttribute("href", /^https:\/\/context\.ofrecord\.test\/teams\//);
  await expectNoAxeViolations(page);

  // A link no app recognizes is said at the field.
  await paste("https://elsewhere.example/thread/1");
  await expect(page.getByRole("alert")).toHaveText("No connected app recognizes that link.");
  await page.getByRole("button", { name: "Cancel" }).click();

  // The row's menu removes it from the case; the tie's record is kept on the server.
  await outlook.getByRole("link").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from case" }).click();
  await expect(page.getByRole("region", { name: "Outlook" })).toHaveCount(0);
  await expect(teams).toBeVisible();
});
