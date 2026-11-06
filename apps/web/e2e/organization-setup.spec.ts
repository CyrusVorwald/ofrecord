import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { api } from "./support/api.ts";
import { organizationSlug, requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { message, search } from "./support/mailpit.ts";
import {
  expectNoAxeViolations,
  openSettings,
  openSettingsAt,
  openSidebar,
  phone,
  settingsNav,
  settingsSections,
} from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { type SignedIn, signedInPage } from "./support/session.ts";

type Members = {
  items: { id: string; email: string; status: string }[];
  next_cursor: string | null;
};

/** Removes the member a failed run left behind, so no run leaves one. */
async function removeIfLeft(admin: SignedIn, email: string) {
  const calls = api(admin.ctx);
  let cursor: string | null = null;
  do {
    const read: Members = await calls.get(
      `/api/v1/members?limit=200${cursor ? `&cursor=${cursor}` : ""}`,
    );
    const left = read.items.find((m) => m.email === email && m.status !== "removed");
    if (left) await calls.post(`/api/v1/members/${left.id}/remove`);
    cursor = left ? null : read.next_cursor;
  } while (cursor);
}

/**
 * An operator creates an Organization with the CLI, which invites its administrator by email; on a
 * first sign-in the administrator's first screen has no project and leads to making one. An
 * organization has no delete, so each run adds one, `exit-<marker>`, to the database.
 */
test("an operator creates an organization, whose administrator starts with no project", async ({
  page,
  playwright,
  origin,
}) => {
  const inbox = requireService("MAILPIT_URL");
  test.skip(
    !requireService("DATABASE_URL") || !inbox,
    "The CLI needs DATABASE_URL and MAILPIT_URL.",
  );
  const slug = `exit-${marker()}`;
  const name = `Exit ${slug}`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "apps/api/src/create-organization.ts",
      ...["--slug", slug, "--name", name],
      ...["--admin-email", "admin@example.com", "--admin-name", "Avery Admin"],
    ],
    { cwd: fileURLToPath(new URL("../../../", import.meta.url)), env: process.env },
  );
  expect(stdout).toContain(`created organization ${slug}`);
  await expect
    .poll(async () => (await search(inbox as string, `to:admin@example.com ${slug}`)).length, {
      message: `the invitation to ${name}`,
      ...pollOptions,
    })
    .toBeGreaterThan(0);
  const admin = await signedInPage({ playwright, page, baseURL: origin }, "admin", slug);
  try {
    // A new organization opens on Getting started, ticked from what it has (wave 7, CMP-5).
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Getting started" })).toBeVisible();
    await expect(page.getByText("0 of 4 done.", { exact: false })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole("link", { name: "New project" }).click();
    await expect(page).toHaveURL("/settings/projects");
  } finally {
    await admin.ctx.dispose();
  }
});

test("an administrator invites a member, grants and revokes a role, and removes them", async ({
  page,
  signedIn,
}) => {
  const inbox = requireService("MAILPIT_URL");
  test.skip(!inbox, "MAILPIT_URL is not set, so there is no inbox to read the invitation from.");
  const admin = await signedIn("admin");
  const email = `${marker()}@example.com`;
  try {
    await page.goto("/work");
    await openSettingsAt(page, "members");
    // A phone opens the list of sections first (SET-X2).
    if (phone(page)) await page.getByRole("link", { name: /^Members/ }).click();
    await expect(page).toHaveURL("/settings/members");
    await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeAttached();

    // Exactly: Invite alone, not Invite again in a removed member's menu.
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    const invite = page.getByRole("form", { name: "Invite people" });
    await invite.getByRole("textbox", { name: "Email addresses" }).fill(email);
    await invite.getByRole("textbox", { name: "Name (optional)" }).fill("Ines Invitee");
    await invite.getByRole("radio", { name: /^Requester/ }).check();
    await invite.getByRole("radio", { name: "Purchasing" }).check();
    await invite.getByRole("button", { name: "Send invite" }).click();
    await expect(
      page
        .getByRole("region", { name: "Notifications" })
        .getByText("Invited Ines Invitee as Requester in Purchasing"),
    ).toBeVisible();
    const row = page.locator('li[id^="member-"]').filter({ hasText: email });
    await expect(row.locator("> *").first()).toBeFocused();
    await expect(row).toContainText(/Invited (just now|\d+m ago)/);
    await expect(row).toContainText("Requester · Purchasing");
    await expectNoAxeViolations(page);

    let sent: Awaited<ReturnType<typeof search>> = [];
    await expect
      .poll(async () => {
        sent = await search(inbox as string, `to:${email}`);
        return sent.length;
      }, pollOptions)
      .toBe(1);
    const mail = await message(inbox as string, (sent[0] as { ID: string }).ID);
    expect(mail.Subject).toBe("Avery Admin invited you to Example");
    expect(mail.Text).toContain(`/auth/sign-in?organization=${organizationSlug()}&login_hint=`);

    /** Chooses `item` in Ines's menu, opened from her row's "..." control. */
    const choose = async (item: string) => {
      await row.hover();
      await row.getByRole("button", { name: "Actions for Ines Invitee" }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    // Add a role: the place, then the role, each a press, said in a toast (admin walkthrough 3.2).
    await choose("Add a role…");
    await page
      .getByRole("menu", { name: "Where" })
      .getByRole("menuitem", { name: "Purchasing" })
      .click();
    await page
      .getByRole("menu", { name: "Roles in Purchasing" })
      .getByRole("menuitemradio", { name: /^Approver/ })
      .click();
    await expect(row).toContainText("Approver · Purchasing");

    // Remove role, the chip's last item, is made at once and said in a toast whose Undo grants it
    // again and puts focus back on its chip (SA-1, admin walkthrough 3.4).
    await row.getByRole("button", { name: "Approver in Purchasing. Change role" }).click();
    await page.getByRole("menuitem", { name: "Remove role" }).click();
    const toast = page
      .getByRole("region", { name: "Notifications" })
      .getByText("Revoked Approver in Purchasing from Ines Invitee");
    await expect(toast).toBeVisible();
    await expect(row).not.toContainText("Approver · Purchasing");
    await expect(row).toContainText("Requester · Purchasing");
    await page
      .getByRole("region", { name: "Notifications" })
      .getByRole("dialog", { name: "Revoked Approver in Purchasing from Ines Invitee" })
      .getByRole("button", { name: "Undo" })
      .click();
    const back = row.getByRole("button", { name: "Approver in Purchasing. Change role" });
    await expect(back).toBeVisible();
    await expect(back).toBeFocused();

    await choose("Cancel invitation");
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel invitation" }).click();
    await expect(page.getByRole("heading", { name: /^Removed \d+$/ })).toBeVisible();
    await expect(page.locator('li[id^="member-"]').filter({ hasText: email })).toContainText(
      "No roles",
    );
  } finally {
    await removeIfLeft(admin, email);
  }
});

test("an administrator creates a project, renames it, enables a template, and archives and restores it", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const slug = `field-office-${run}`;
  const name = `Field office ${run}`;
  const renamed = `${name} North`;
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    await page.goto("/work");
    await openSettings(page);
    await (await settingsNav(page)).getByRole("link", { name: "Projects" }).click();
    await expect(page).toHaveURL("/settings/projects");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeAttached();
    await page.getByRole("button", { name: "New project" }).click();
    const form = page.getByRole("form", { name: "New project" });
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await expect(form.getByRole("button", { name: `Address: ${slug}` })).toBeVisible();
    await form.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(`/settings/projects/${slug}`);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(name);
    await expect(heading).toBeFocused();

    // The name is a field always shown: Enter renames, with no Rename or Save to press.
    await page.getByRole("textbox", { name: "Name" }).fill(renamed);
    await page.keyboard.press("Enter");
    await expect(heading).toHaveText(renamed);

    // Templates open from New process (AU-12); enabling one opens its process, whose report says
    // what it found (authoring A3).
    await page.getByRole("button", { name: "New process" }).click();
    await page.getByRole("tab", { name: "From a template" }).click();
    const purchase = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "Purchase request", level: 3 }) });
    await expect(purchase).toContainText("Install the Purchase request template:");
    await purchase.getByRole("button", { name: "Enable" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`, {
      timeout: 20_000,
    });
    await expect(page.getByRole("heading", { name: "Purchase request", level: 1 })).toBeFocused();
    await expect(page.getByRole("main")).toContainText("Every approved case passes Legal review.");
    await expectNoAxeViolations(page);
    await page.goto(`/settings/projects/${slug}`);

    await page.goto("/work");
    await openSidebar(page);
    await expect(
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("list", { name: "Projects" })
        .getByRole("button", { name: renamed }),
    ).toBeVisible();
    if (phone(page)) await page.keyboard.press("Escape");

    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    await page.goto(`/settings/projects/${slug}`);
    // Reversible, so archived at once (FB-4): refused here while a case is open, under the button.
    const archive = page.getByRole("button", { name: "Archive project" });
    await archive.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText(
      `${renamed} has 1 open case. Close it before archiving it.`,
    );
    const active = page.getByRole("link", { name: "Active cases" });
    await expect(active).toHaveAttribute("href", new RegExp(`/projects/${slug}/cases\\?`));
    await expect(active).toHaveAttribute("href", /final_state=active/);

    await api(admin.ctx).post(`${started.casePath}/close-case`, { reason: `E2E ${run}` });
    await archive.click();
    await expect(page.getByText(`Archived ${renamed}`)).toBeVisible();
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore project" })).toBeFocused();

    await (await settingsNav(page)).getByRole("link", { name: "Projects" }).click();
    const archived = page.getByRole("list", { name: "Archived projects" });
    await expect(archived.getByText(renamed)).toBeVisible();
    await expect(
      page.locator("#main").getByRole("list", { name: "Projects", exact: true }),
    ).not.toContainText(renamed);

    await page.goto("/settings/projects");
    await archived.getByText(renamed).click();
    await page.getByRole("button", { name: "Restore project" }).click();
    await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

test("a member who administers nothing has only their own account's settings", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/work");
  // The account's sections open on Profile, as Linear's do; a phone opens their list (SA-13).
  await openSettingsAt(page, "profile");
  const sections = settingsSections(await settingsNav(page));
  await expect(sections).toHaveText([
    "Profile",
    "Preferences",
    "Notifications",
    "Delegations",
    "Webhooks",
    "Connected accounts",
    "Connected clients",
  ]);
  // A section of the administrators' says so, and leads to the reader's own (SET-X3).
  await page.goto("/settings/members");
  await expect(page.getByText("Members is for administrators")).toBeVisible();
  // A phone taps the way on at touch size.
  const on = page.getByRole("link", { name: "Go to Profile" });
  const box = await on.boundingBox();
  if (page.viewportSize()?.width === 390) expect(box?.height).toBeGreaterThanOrEqual(44);
  await on.click();
  await expect(page).toHaveURL("/settings/profile");
});

test("a viewer, who may neither administer nor delegate, has their notifications and connected clients alone", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  // The seed grants every person a role that may delegate; this reader's session holds only what
  // reads the project, as a Viewer's does.
  await page.route(/\/api\/v1\/whoami$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      permissions: { organization: string[]; projects: Record<string, string[]> };
    };
    body.permissions.projects = Object.fromEntries(
      Object.keys(body.permissions.projects).map((id) => [id, ["project.read"]]),
    );
    await route.fulfill({ response, json: body });
  });
  await page.goto("/work");
  await openSettingsAt(page, "profile");
  await expect(settingsSections(await settingsNav(page))).toHaveText([
    "Profile",
    "Preferences",
    "Notifications",
    "Webhooks",
    "Connected accounts",
    "Connected clients",
  ]);
  await page.goto("/settings/delegations");
  await expect(page.getByText("Delegations is for members who decide")).toBeVisible();
});

test("on a phone an archive refused for open cases is brought into view, its link at touch size", async ({
  page,
  signedIn,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "The touch size is a phone's.");
  const admin = await signedIn("admin");
  const name = `Archive refused ${marker()}`;
  const { slug } = await projectWithTemplate(admin.ctx, name);
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: marker(), projectSlug: slug });
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "Archive project" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "has 1 open case" });
    await expect(alert).toBeInViewport();
    const link = await alert.getByRole("link", { name: "Active cases" }).boundingBox();
    expect(link?.height).toBeGreaterThanOrEqual(44);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});
