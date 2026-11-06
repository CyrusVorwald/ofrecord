import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { expectStill } from "./support/stability.ts";

// The fake Slack workspace belongs to one Organization in the deployment at a time
// (chat_workspaces_live_unique), so these tests sign in to the shared seeded one.
test.use({ sharedOrganization: true });

/**
 * The integrations directory is where integrations are done (wave 7, slice C; walkthrough admin
 * task 8): Add on Slack goes straight to Slack's page to allow it and comes back to the directory,
 * which says so and offers the second half, connecting the reader's own account; Manage opens the
 * section that manages it, focused. The dev profile's fake Slack plays Slack's side. Another run
 * may have added the workspace already, the fake holding one, so each half runs on what it finds.
 */
test("Add on Slack goes to Slack's consent and back to the directory, and Manage lands on the section", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/settings/integrations");
  const list = page.getByRole("list", { name: "Integrations" });
  // The Slack row once its read answered: Add while no workspace is added, else Manage.
  await expect(list.getByRole("link", { name: /^(Add|Manage) Slack$/ })).toBeVisible();
  await expect(list.getByText("Checking")).toHaveCount(0);
  // Each row's action holds still under hover and focus (ST-1); a press leaves the page.
  for (const act of ["hover", "focus"] as const)
    await expectStill(page, list.getByRole("link", { name: /^(Add|Manage) Slack$/ }), act);
  const add = list.getByRole("link", { name: "Add Slack" });
  if (await add.isVisible()) {
    // Two presses from the directory to the workspace added: Add, then Allow on Slack's page.
    await add.click();
    await expect(page.getByRole("heading", { name: "Add OfRecord to Kettle Basin" })).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/\/settings\/integrations\?slack=added$/);
    await expect(page.getByText("OfRecord is in your Slack workspace.")).toBeVisible();
  }
  await expect(list.getByText(/In Kettle Basin\. Added (by .+ )?on \d+ \w+ \d{4}\./)).toBeVisible();
  await expectNoAxeViolations(page);

  // The second half, where the admin's own Slack is not connected yet: one press, then Slack's.
  const connect = list.getByRole("link", { name: "Connect Slack" });
  if (await connect.isVisible()) {
    for (const act of ["hover", "focus"] as const) await expectStill(page, connect, act);
    await connect.click();
    await expect(page.getByRole("heading", { name: "Sign in to Kettle Basin" })).toBeVisible();
    const run = marker()
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase();
    await page.getByLabel("Slack user id").fill(`U${run.slice(-12)}`);
    await page.getByRole("button", { name: "Continue as this user" }).click();
    await page.waitForURL(/\/settings\/integrations\?slack=connected$/);
    // The web app's copy, which its stories hold: here, that the account is connected.
    await expect(
      page.getByRole("status").filter({ hasText: /^Your Slack account is connected\./ }),
    ).toBeVisible();
    await expect(list.getByRole("link", { name: "Connect Slack" })).toHaveCount(0);
  }

  // Manage opens Organization at its Slack section, which has focus, not the page's top.
  await list.getByRole("link", { name: "Manage Slack" }).click();
  await expect(page).toHaveURL(/\/settings\/organization#slack$/);
  const section = page.getByRole("region", { name: "Slack" });
  await expect(section).toBeFocused();
  await expect(section).toBeInViewport();
});
