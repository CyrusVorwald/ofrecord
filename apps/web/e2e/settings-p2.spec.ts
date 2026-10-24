import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openSettingsAt, phone, settingsNav } from "./support/page.ts";
import { subawardProject } from "./support/subaward.ts";

/**
 * Wave 7, SA-13: the settings' navigation in the sidebar's place, as Linear's, with Back to app to
 * the page left and a search that opens a section; each section's page under its visible title.
 */
test("the settings navigation takes the sidebar's place, searches, and goes back to the app", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/work");
  await openSettingsAt(page, "members");
  const nav = await settingsNav(page);
  await nav.getByRole("searchbox", { name: "Search settings" }).fill("webhook");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/webhooks$/);
  await expect(page.getByRole("heading", { name: "Webhooks", level: 1 })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await (await settingsNav(page)).getByRole("link", { name: "Back to app" }).click();
  await expect(page).toHaveURL("/work");
  // Out of Settings, the app's own navigation is back.
  if (!phone(page)) await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
});

/** Wave 7, SA-13: Profile holds the reader's name, address, time zone, and other sessions. */
test("Profile holds the name, the address, the time zone, and the other sessions", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/settings/profile");
  await expect(page.getByRole("heading", { name: "Profile", level: 1 })).toBeVisible();
  await expect(page.getByText(/^requester@example\.com\. You sign in/)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Time zone" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out of other sessions" }).click();
  // Asked first; Cancel leaves every session as it was.
  const asked = page.getByRole("group", { name: "Sign out of other sessions" });
  await expect(asked).toContainText("Anyone signed in as you elsewhere must sign in again.");
  await asked.getByRole("button", { name: "Cancel" }).click();
  expect(await axe(page)).toEqual([]);
});

/**
 * Wave 7, SA-10: the projects list counts each project's work; a project's page folds the
 * organization's policies under one line and lists its people, with Grant a role.
 */
test("a project's settings lead with its own work and its people", async ({
  page,
  person,
  signedIn,
}) => {
  const { ctx } = await person("admin");
  const run = marker();
  const project = await api(ctx).post<{ name: string; slug: string }>("/api/v1/projects", {
    name: `People ${run}`,
  });
  await signedIn("admin");
  await page.goto("/settings/projects");
  await expect(
    page.getByRole("link", { name: new RegExp(`^${project.name} 0 open cases · 0 processes`) }),
  ).toBeVisible();
  await page.goto(`/settings/projects/${project.slug}`);
  await expect(
    page.getByRole("button", { name: /organization polic(y applies|ies apply) here/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Grant a role" }).click();
  await page
    .getByRole("combobox", { name: "Member" })
    .selectOption({ label: "Riley Requester (requester@example.com)" });
  const form = page.getByRole("form", { name: "Grant a role to Riley Requester" });
  await form.getByRole("combobox", { name: "Role" }).selectOption({ label: "Viewer" });
  await form.getByRole("button", { name: "Grant" }).click();
  const people = page.getByRole("list", { name: `People in ${project.name}` });
  await expect(people).toContainText("Viewer");
  await expect(people).toContainText("Riley Requester");
  expect(await axe(page)).toEqual([]);
});

/**
 * Wave 7, SET-X4: everyone outside the organization in one place on Members, found by the search,
 * and disabled there, asked first.
 */
test("Members lists the people outside the organization and disables one", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const made = await subawardProject(person, `Outside ${run}`);
  const record = await made.partyNamed(`Brindle Creek ${run}`);
  const name = `Nora Vance ${run}`;
  await made.calls.post(`/api/v1/records/${record.id}/participants`, {
    email: `nora-${run}@brindle.example`,
    display_name: name,
  });
  await signedIn("admin");
  await page.goto(`/settings/members?q=${encodeURIComponent(run)}`);
  const outside = page.getByRole("list", { name: "Outside participants" });
  await expect(outside).toContainText(name);
  await expect(outside).toContainText(`Brindle Creek ${run}`);
  await expect(outside).toContainText("Not asked yet");
  expect(await axe(page)).toEqual([]);
  await outside.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Disable" }).click();
  await page
    .getByRole("group", { name: "Disable" })
    .getByRole("button", { name: "Disable" })
    .click();
  await expect(page.getByText(`Disabled ${name}. Their links no longer work.`)).toBeVisible();
  await expect(outside).toContainText("Disabled");
});

/** Wave 7, SA-12: back from the stand-in Slack after Cancel, Organization says nothing changed. */
test("cancelling Add to Slack comes back saying so", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/organization");
  const add = page.getByRole("link", { name: "Add to Slack" });
  // Another run may have added it already; Add to Slack is offered only while none is.
  test.skip(!(await add.isVisible()), "OfRecord is already in the Slack workspace.");
  await add.click();
  await expect(page.getByText("This page stands in for Slack in the demo.")).toBeVisible();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/settings\/organization\?slack=cancelled$/);
  await expect(
    page.getByRole("status").filter({ hasText: "Adding to Slack was cancelled" }),
  ).toBeVisible();
});

/** The owner's decision of 22 October: the audit log's filters saved as a view and opened again. */
test("the audit log's filters are saved as a view and opened again", async ({ page, signedIn }) => {
  const run = marker();
  await signedIn("admin");
  await page.goto("/settings/audit-log?kind=role.granted&own=true");
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: "Save as view" }).click();
  const form = page.getByRole("form", { name: "Save as view" });
  await form.getByRole("textbox", { name: "Name" }).fill(`Own grants ${run}`);
  await form.getByRole("button", { name: "Save view" }).click();
  await expect(page).toHaveURL(/view=/);
  await page.goto("/settings/audit-log");
  await page.getByRole("button", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: `Own grants ${run}` }).click();
  await expect(page).toHaveURL(/kind=role\.granted/);
  await expect(page).toHaveURL(/own=true/);
  await page.getByRole("button", { name: "Delete view" }).click();
  await page
    .getByRole("group", { name: "Delete view" })
    .getByRole("button", { name: "Delete view" })
    .click();
  await expect(page.getByText(`Deleted Own grants ${run}`)).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

/**
 * The owner's decision of 22 October and the admin walkthrough's slice B: the working calendar is
 * in force with nothing to confirm; a closed day saves on its own, with Undo, and reads as the day
 * typed for a reader west of UTC (the walkthrough's 6.2); Undo takes it back.
 */
test.describe("in Los Angeles", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("a closed day saves on its own and reads as the day typed", async ({ page, signedIn }) => {
    // The organization's calendar is one for every project of the run; one of them changes it.
    test.skip(test.info().project.name !== "desktop", "The desktop project changes the calendar.");
    await signedIn("admin");
    await page.goto("/settings/organization");
    const section = page.getByRole("region", { name: "Working calendar" });
    await expect(section.getByText(/^Deadlines count in /)).toBeVisible();
    await expect(section.getByRole("button", { name: "Confirm" })).toHaveCount(0);
    // A run stopped before its Undo left the day; take it out first, saved as any part is.
    const left = section.getByRole("button", { name: "Remove 24 December 2026" });
    if (await left.isVisible()) {
      await left.click();
      await expect(left).toHaveCount(0, { timeout: 15_000 });
    }
    await section.getByLabel("Add a closed day").fill("2026-12-24");
    await section.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText("Deadlines now skip 24 December 2026")).toBeVisible();
    await expect(section.getByText("24 December 2026", { exact: true })).toBeVisible();
    // The page with the closed day added, every control named by a real label (review S9).
    expect(await axe(page)).toEqual([]);
    // The newest toast's Undo, the add's.
    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect(section.getByText("24 December 2026", { exact: true })).toHaveCount(0);
  });
});
