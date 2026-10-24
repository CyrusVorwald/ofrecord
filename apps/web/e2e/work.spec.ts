import { api } from "./support/api.ts";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { openSidebar, phone } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";
import { driveToApproval } from "./support/purchase.ts";
import { chooseAndReadTop, inboxRow, longVendor, paneScroller } from "./support/work.ts";

// My work against the running app: what waits on the approver, and that deciding takes it off.

test("My work lists what is waiting on the approver and opens its requirement", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toContainText("Approval");
  // What it asks, as the engine says it.
  await expect(row).toContainText("Decide on Approval.");
  await row.click();
  // From 1280 px the row is chosen beside the list; on a phone it opens its case.
  await expect(page).toHaveURL(
    phone(page)
      ? `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`
      : `/work?case=${atApproval.caseId}&requirement=approval`,
  );
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
  if (!phone(page)) {
    await expect(row).toHaveAttribute("aria-current", "page");
    // The case page's own Decide on control stays on the case page.
    await expect(page.locator("header").getByRole("button", { name: /^Decide on/ })).toHaveCount(0);
  }
});

test("after approving, My work no longer lists it", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await inboxRow(page, atApproval.caseNumber).click();
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await approve.click();
  await expect(approve).toHaveCount(0);
  if (!phone(page)) {
    // Beside the list, the row leaves once the server confirms, and nothing is left to choose.
    await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(0);
    await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Nothing else is waiting on you." }),
    ).toBeAttached();
  }
  await openSidebar(page);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "My work" })
    .click();
  await expect(page).toHaveURL(/\/work$/);
  await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(0);
});

test("Enter on a row opens it with focus on the page", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();

  await row.press("Enter");
  await expect(page).toHaveURL(/requirement=approval/);
  if (phone(page)) {
    // An assignment opens its requirement with focus on its name.
    await expect(page.locator("#requirement-heading")).toBeFocused();
    await page.goBack();
  } else {
    // Beside the list, Enter goes to the requirement's name, never the decision, so a second
    // Enter decides nothing (the daily walkthrough, D-1); D goes on to the decision.
    await expect(page).toHaveURL(/\/work\?/);
    await expect(page.locator("#requirement-heading")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await expect(page.getByText(/^You chose /)).toHaveCount(0);
  }
  // A followed case's comments opened by Enter are the Inbox's (inbox.spec.ts).
});

test("j from the page chooses a row beside the list, and a decision there goes on to the next", async ({
  page,
  person,
  origin,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  // It drives a second case to Approval in its own body, as many commands again as the fixture.
  test.slow();
  const next = await driveToApproval({
    requester: (await person("requester")).ctx,
    reviewer: (await person("reviewer")).ctx,
    marker: `${atApproval.run}n`,
    baseURL: origin,
  });
  await onlyWorkOn(page, [atApproval.caseId, next.caseId]);
  await page.goto("/work");
  const first = inboxRow(page, atApproval.caseNumber);
  const second = inboxRow(page, next.caseNumber);
  await expect(second).toBeVisible();
  await expect(page.getByText(/^\d+ waiting on you$/)).toBeVisible();

  // No Tab first: j chooses the first row and shows its decision.
  await page.keyboard.press("j");
  await expect(first).toBeFocused();
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await expect(pane.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();

  // Enter opens it at the requirement's name; D goes to the decision, and once the server confirms
  // it, the next row is chosen.
  await page.keyboard.press("Enter");
  await expect(pane.locator("#requirement-heading")).toBeFocused();
  await page.keyboard.press("d");
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeFocused();
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/work?case=${next.caseId}&requirement=approval`);
  await expect(second).toBeFocused();
  await expect(first).toHaveCount(0);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: new RegExp(`Next: Case ${next.caseNumber}, .+, Approval`) }),
  ).toBeAttached();
  await expect(
    page
      .getByRole("region", { name: `Case ${next.caseNumber}` })
      .getByRole("heading", { level: 2, name: "Approval" }),
  ).toBeVisible();
});

test("Open case from the pane, then Back, returns to the row chosen", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await row.click();
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await pane.getByRole("link", { name: "Open case" }).click();
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  // The address changes before the case page is drawn, and until it is My work stays on screen, as
  // a slow page leaves it; Back only returns to the row once the list is left and the case shows.
  await expect(page.getByRole("region", { name: "Waiting on you" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  await page.goBack();
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  // Each stage waited for in turn, so a slow one is named: the list, the pane, then focus.
  await expect(row).toBeVisible();
  await expect(pane.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("aria-current", "page");
});

test("I assigns the active row and the row shows you, and I again unassigns it", async ({
  page,
  atPool: atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  const link = inboxRow(page, atApproval.caseNumber);
  // The approval waits on anyone with the Approver role: the row shows no owner and no control.
  await expect(link).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);
  await expect(row.getByRole("img", { name: /^Assigned to/ })).toHaveCount(0);

  // j puts the cursor on the row; I assigns it, once the server answers.
  await page.keyboard.press("j");
  await expect(link).toBeFocused();
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.keyboard.press("i"),
  ]);
  expect(answer.status()).toBe(200);
  const mine = row.getByRole("img", { name: "Assigned to you" });
  await expect(mine).toBeVisible();
  await expect(link).toBeFocused();
  const detail = await api(atApproval.approver.ctx).get<{
    evaluation: { requirements: { id: string; claimedBy?: string }[] };
  }>(atApproval.casePath);
  expect(detail.evaluation.requirements.find((r) => r.id === "approval")?.claimedBy).toBeDefined();

  // I again gives it back to the pool.
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.keyboard.press("i"),
  ]);
  await expect(mine).toHaveCount(0);
  await expect(link).toBeFocused();

  // Taken from the row's menu, the row keeps its place and focus returns to it.
  await link.click({ button: "right" });
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.getByRole("menuitem", { name: /^Assign/ }).click(),
  ]);
  await expect(mine).toBeVisible();
  await expect(link).toBeFocused();
});

test("a file opened in the pane shows beside the decision, and Escape goes back", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto(`/work?case=${atApproval.caseId}&requirement=approval`);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const name = `Quote ${atApproval.run}`;
  const file = pane.getByRole("link", { name, exact: true });
  await file.click();
  // It opens in the pane, on My work, the row still chosen.
  await expect(page).toHaveURL(
    new RegExp(`/work\\?case=${atApproval.caseId}&requirement=approval&file=`),
  );
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("heading", { name })).toBeFocused();
  // It takes the list's column, the list kept behind it, the sidebar as it was (ST-6).
  await expect(inboxRow(page, atApproval.caseNumber)).toBeHidden();
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeInViewport();
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  await expect(file).toBeFocused();
  // The list is back, its row still chosen.
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveAttribute("aria-current", "page");
  await expect(pane.getByRole("link", { name: "Open case" })).toBeVisible();
});

test("d on the current row puts focus on its decision", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await page.keyboard.press("j");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();
  await page.keyboard.press("d");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
});

test("Filter reaches a row past the pages read, as the server filters", async ({
  page,
  person,
  atApproval,
}) => {
  // A requirement only this case has, after its approval, so the deadline order puts it later.
  const name = `Sign-off ${atApproval.run}`;
  const admin = await person("admin");
  await api(admin.ctx).post(`${atApproval.casePath}/add-requirement`, {
    reason: `A sign-off for ${atApproval.run}.`,
    requirement: {
      id: "sign-off",
      name,
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
    },
  });
  try {
    // One row a page, so the requirement is past the first page whatever else waits.
    await page.route(/\/api\/v1\/assignments\?/, (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "1");
      return route.continue({ url: url.toString() });
    });
    await page.goto("/work");
    const list = page.getByRole("region", { name: "Waiting on you" });
    const signOff = list.getByRole("link").filter({ hasText: name });
    await expect(list.getByRole("link")).toHaveCount(1);
    await expect(signOff).toHaveCount(0);

    await page.getByRole("button", { name: "Filter" }).click();
    await page.getByRole("menuitemradio", { name }).click();
    await expect(page).toHaveURL(/[?&]ask=/);
    await expect(signOff).toBeVisible();
    await expect(list.getByRole("link")).toHaveCount(1);
    // The count is the server's, of what the filter keeps.
    await expect(page.getByText(/^1 waiting$/)).toBeVisible();

    // Back undoes the filter: the first page again, without the row.
    await page.keyboard.press("Escape");
    await page.goBack();
    await expect(page).not.toHaveURL(/ask=/);
    await expect(signOff).toHaveCount(0);
    await expect(list.getByRole("link")).toHaveCount(1);
  } finally {
    await cleanUp(admin.ctx, atApproval.casePath);
  }
});

test("a row newly chosen opens its pane at its top, then lands on its decision", async ({
  page,
  person,
  origin,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  // It drives a second case to Approval in its own body, as many commands again as the fixture.
  test.slow();
  // Two cases at Approval whose titles alone are taller than the pane, so even the outline a pane
  // shows before it settles scrolls: a scroll box kept from the last row could keep its position.
  const drive = (suffix: string) =>
    driveToApproval({
      requester: requester.ctx,
      reviewer: reviewer.ctx,
      marker: `${atApproval.run}${suffix}`,
      vendor: longVendor(`${atApproval.run}${suffix}`),
      baseURL: origin,
    });
  const [requester, reviewer] = [await person("requester"), await person("reviewer")];
  const first = await drive("a");
  const second = await drive("b");
  await onlyWorkOn(page, [first.caseId, second.caseId]);
  await page.goto("/work");
  const pane = (n: number) => page.getByRole("region", { name: `Case ${n}` });
  const approve = (n: number) => pane(n).getByRole("button", { name: "Approve", exact: true });
  // The second case is read first; the list reads ahead around the row chosen besides, so
  // choosing it again draws it from the cache: the pane never empties while it loads.
  await inboxRow(page, second.caseNumber).click();
  await expect(approve(second.caseNumber)).toBeVisible();
  await inboxRow(page, first.caseNumber).click();
  await expect(approve(first.caseNumber)).toBeVisible();
  // Once the pane has stopped bringing its decision into view, the reader scrolls it.
  await page.waitForTimeout(2_100);
  await (await paneScroller(page, first.caseNumber)).evaluate((el) => {
    el.scrollTop = 200;
  });
  expect(await (await paneScroller(page, first.caseNumber)).evaluate((el) => el.scrollTop)).toBe(
    200,
  );
  // The first frame of the second case is at its top, though its outline alone scrolls past 200.
  const shown = await chooseAndReadTop(inboxRow(page, second.caseNumber), second.caseNumber);
  expect(shown.room).toBeGreaterThan(200);
  expect(shown.top).toBe(0);
  // Then it lands on its decision, as it does for any row chosen.
  await expect(approve(second.caseNumber)).toBeInViewport();
});
