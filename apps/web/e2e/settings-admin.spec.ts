import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { grantRole } from "./support/projects.ts";

/**
 * Wave 7, SA-3: an administrator who grants themselves a role is found by "Acted on their own
 * item", the screen reads the server's sentence, and Export CSV asks first, records it, and lists
 * the export, ready to download once the worker builds it.
 */
test("the audit log finds an act on one's own item, and exports it", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const admin = await person("admin");
  const project = await api(admin.ctx).post<{ id: string; name: string }>("/api/v1/projects", {
    name: `Audit ${run}`,
  });
  await grantRole(admin.ctx, "admin@example.com", "Viewer", project.id);
  await signedIn("admin");
  await page.goto("/settings/audit-log?own=true");
  const row = page.getByRole("button", { name: new RegExp(`Granted Viewer in ${project.name}`) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Own item");
  await expectNoAxeViolations(page);
  await row.click();
  await expect(page.getByText("role.granted").first()).toBeVisible();

  // One press (admin walkthrough 9.3): no question; the export is followed in a toast, as every
  // export the app waits on is, and downloads from its Download once built (final review I6).
  await page.getByRole("button", { name: "Export CSV" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(
    page.getByText(
      /^Building the audit log export of \d+ events?, a ZIP with the CSV\. You are emailed a link too\.$/,
    ),
  ).toBeVisible();
  const downloaded = page.waitForEvent("download", { timeout: 60_000 });
  await expect(page.getByRole("button", { name: "Download" })).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: test.info().outputPath("audit-export-ready.png") });
  await page.getByRole("button", { name: "Download" }).click();
  expect((await downloaded).suggestedFilename()).toMatch(/audit-log-.*\.zip$/);
  await page.goto("/settings/exports");
  const exported = page.getByRole("list", { name: "Exports" }).getByRole("listitem").first();
  await expect(exported).toContainText("Audit log");
  await expect(exported.getByRole("button", { name: "Download" })).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);
});

/** Wave 7, SA-4: choosing Admin says what it allows and asks no project, granted across the organization. */
test("choosing an organization role asks no project", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/members?invite=true");
  const form = page.getByRole("form", { name: "Invite people" });
  await expect(form.getByRole("radio", { name: "Purchasing" })).not.toBeChecked();
  await form.getByRole("radio", { name: /^Admin/ }).check();
  await expect(form.getByRole("group", { name: "Where" })).toHaveCount(0);
  await expect(form.getByText("Admin is granted across the organization.")).toBeVisible();
  await expect(form.getByText(/^Administers the organization\./)).toBeVisible();
  await expectNoAxeViolations(page);
});

/**
 * A form the address opens (`?invite`) takes the address's ask off before its dialog pushes its
 * own history entry, so Cancel steps that entry back off and the next Back leaves the page, never
 * reopening the form; Back alone closes it the same way (end of wave 7, `useAskedToOpen`).
 */
test("a form the address opens leaves no history entry behind", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/roles");
  await page.goto("/settings/members?invite=true");
  const form = page.getByRole("form", { name: "Invite people" });
  await expect(form).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/members$/);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/members$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/roles$/);
  await expect(page.getByRole("form", { name: "Invite people" })).toHaveCount(0);

  await page.goto("/settings/members?invite=true");
  await expect(form).toBeVisible();
  await page.goBack();
  await expect(form).toBeHidden();
  await expect(page).toHaveURL(/\/settings\/members$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/roles$/);
});

/**
 * A phone's menu is a sheet with a history entry of its own (CT-7, end of wave 7): Back closes it
 * and stays on the page; an item that goes somewhere goes from the page's own entry, so Back from
 * there returns to the page with no menu.
 */
test("on a phone, Back closes a menu sheet, and Back from where its item went returns to the page", async ({
  page,
  signedIn,
}) => {
  test.skip(!phone(page), "A menu is a sheet below 768 px.");
  await signedIn("admin");
  await page.goto("/settings/roles");
  await page.goto("/settings/members");
  const more = page.getByRole("button", { name: /^Actions for / }).first();
  await more.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/members$/);
  await more.click();
  await page.getByRole("menuitem", { name: "Open" }).click();
  await expect(page).toHaveURL(/\/settings\/members\/[^/]+$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/members$/);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/roles$/);
});

/**
 * Wave 7, SA-4, SA-5, SA-14: the roles a person can read, one directory of integrations, and how
 * people sign in, each a settings section an administrator reaches.
 */
test("roles, integrations, and sign-in read for an administrator", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/roles");
  const approver = page.getByRole("button", { name: /^Approver/ });
  await approver.click();
  await expect(page.getByRole("list", { name: "What Approver allows" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.goto("/settings/integrations");
  const list = page.getByRole("list", { name: "Integrations" });
  await expect(list.getByText("Microsoft Teams")).toBeVisible();
  await expect(list.getByText("Webhooks", { exact: true })).toBeVisible();
  await expect(list.getByText("Checking")).toHaveCount(0);
  await expectNoAxeViolations(page);
  await list.getByRole("link", { name: /Webhooks$/ }).click();
  await expect(page).toHaveURL(/\/settings\/webhooks$/);

  await page.goto("/settings/sign-in");
  await expect(page.getByText(/Members sign in through your identity provider at/)).toBeVisible();
  await expect(page.getByText(/A session lasts 12 hours/)).toBeVisible();
  // Scanned once Who can join has read its domains: until then the page's column, long enough to
  // scroll, holds nothing that takes focus, which axe refuses (scrollable-region-focusable).
  await expect(page.getByRole("button", { name: "Add domain" })).toBeVisible();
  await expectNoAxeViolations(page);
});

/**
 * Wave 7, SET-X6: Export organization asks first, then is built in the background and listed
 * ready to download. One at a time: an export another run left building is waited out first, so
 * this test always asks for its own.
 */
test("the organization export asks first and is built in the background", async ({
  page,
  person,
  signedIn,
}) => {
  test.skip(phone(page), "One export at a time: the desktop run asks for it.");
  test.setTimeout(240_000);
  const admin = await person("admin");
  const building = async () =>
    (
      await api(admin.ctx).get<{ items: { kind: string; status: string }[] }>("/api/v1/exports")
    ).items.some(
      (e) => e.kind === "organization" && (e.status === "queued" || e.status === "building"),
    );
  await expect.poll(building, { timeout: 120_000, intervals: [2_000] }).toBe(false);
  await signedIn("admin");
  await page.goto("/settings/exports");
  await page.getByRole("button", { name: "Export organization" }).click();
  const asked = page.getByRole("dialog", { name: "Export the organization" });
  await expect(asked).toContainText("Each project whose every case you can read goes in");
  await expectNoAxeViolations(page);
  await asked.getByRole("button", { name: "Export", exact: true }).click();
  await expect(
    page.getByText("Exporting the organization. You are emailed when it is ready."),
  ).toBeVisible();
  const mine = page
    .getByRole("list", { name: "Exports" })
    .getByRole("listitem")
    .filter({ hasText: "Everything the organization holds" })
    .first();
  await expect(mine.getByRole("button", { name: "Download" })).toBeVisible({ timeout: 120_000 });
});
