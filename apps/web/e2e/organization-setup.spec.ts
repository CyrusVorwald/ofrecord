import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { organizationSlug, requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { message, search } from "./support/mailpit.ts";
import { pollOptions } from "./support/poll.ts";
import { startPurchase } from "./support/purchase.ts";
import { type SignedIn, signedInPage } from "./support/session.ts";

/** On a phone the sidebar is a sheet, opened from the page header. */
async function openSidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "Toggle sidebar" }).click();
  }
}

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

test("an administrator invites a member, grants and revokes a role, and removes them", async ({
  page,
  playwright,
  baseURL,
}) => {
  const inbox = requireService("MAILPIT_URL");
  test.skip(!inbox, "MAILPIT_URL is not set, so there is no inbox to read the invitation from.");
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const email = `${marker()}@example.com`;
  try {
    await page.goto("/work");
    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Settings" })
      .click();
    await expect(page).toHaveURL("/settings/members");
    await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeAttached();

    await page.getByRole("button", { name: "Invite" }).click();
    const invite = page.getByRole("form", { name: "Invite a member" });
    await invite.getByRole("textbox", { name: "Email" }).fill(email);
    await invite.getByRole("textbox", { name: "Name" }).fill("Ines Invitee");
    await invite.getByRole("combobox", { name: "Role" }).selectOption({ label: "Requester" });
    await invite.getByRole("combobox", { name: "Where" }).selectOption({ label: "Purchasing" });
    await invite.getByRole("button", { name: "Invite" }).click();
    const row = page.locator('li[id^="member-"]').filter({ hasText: email });
    await expect(row).toBeFocused();
    await expect(row).toContainText("Invited");
    await expect(row).toContainText("Requester in Purchasing");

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

    await row.getByRole("button", { name: "Grant a role to Ines Invitee" }).click();
    const grant = row.getByRole("form", { name: "Grant a role to Ines Invitee" });
    await grant.getByRole("combobox", { name: "Role" }).selectOption({ label: "Approver" });
    await grant.getByRole("combobox", { name: "Where" }).selectOption({ label: "Purchasing" });
    await grant.getByRole("button", { name: "Grant" }).click();
    await expect(row).toContainText("Approver in Purchasing");

    await row.getByRole("button", { name: "Revoke Approver in Purchasing" }).click();
    await expect(row).not.toContainText("Approver in Purchasing");
    await expect(row).toContainText("Requester in Purchasing");

    await row.getByRole("button", { name: "Remove Ines Invitee" }).click();
    await row.getByRole("button", { name: "Remove member" }).click();
    await expect(row).toHaveCount(0);
  } finally {
    await removeIfLeft(admin, email);
    await admin.ctx.dispose();
  }
});

test("an administrator creates a project, renames it, enables a template, and archives and restores it", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const run = marker();
  const slug = `field-office-${run}`;
  const name = `Field office ${run}`;
  const renamed = `${name} North`;
  const settings = page.getByRole("navigation", { name: "Settings" });
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    await page.goto("/work");
    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Settings" })
      .click();
    await settings.getByRole("link", { name: "Projects" }).click();
    await expect(page).toHaveURL("/settings/projects");
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeAttached();
    await page.getByRole("button", { name: "New project" }).click();
    const form = page.getByRole("form", { name: "New project" });
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue(slug);
    await form.getByRole("button", { name: "Create project" }).click();
    await expect(page).toHaveURL(`/settings/projects/${slug}`);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(name);
    await expect(heading).toBeFocused();

    await page.getByRole("button", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(renamed);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(heading).toHaveText(renamed);

    const purchase = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: "Purchase request", level: 3 }) });
    await expect(purchase).toContainText("Install the Purchase request template:");
    await purchase.getByRole("button", { name: "Enable" }).click();
    await expect(purchase).toContainText("Enabled");
    await expect(purchase.getByRole("heading", { name: "Verification report" })).toBeFocused();
    await expect(purchase).toContainText("Every approved case passes Legal review.");

    await page.goto("/work");
    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("button", { name: "Purchasing" })
      .click();
    await expect(page.getByRole("menuitemradio", { name: renamed })).toBeVisible();
    await page.keyboard.press("Escape");

    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "Archive project" }).click();
    const confirm = page.getByRole("group", { name: "Archive project" });
    await expect(confirm).toContainText(
      "Archive the project. Its cases stay readable and no case starts in it.",
    );
    await confirm.getByRole("button", { name: "Archive project" }).click();
    await expect(confirm.getByRole("alert")).toContainText(
      `${renamed} has 1 open case. Close it before archiving it.`,
    );
    const active = page.getByRole("link", { name: "Active cases" });
    await expect(active).toHaveAttribute("href", new RegExp(`/projects/${slug}/cases\\?`));
    await expect(active).toHaveAttribute("href", /final_state=active/);

    await api(admin.ctx).post(`${started.casePath}/close-case`, { reason: `E2E ${run}` });
    await confirm.getByRole("button", { name: "Archive project" }).click();
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore project" })).toBeFocused();

    await settings.getByRole("link", { name: "Projects" }).click();
    const archived = page.getByRole("list", { name: "Archived projects" });
    await expect(archived.getByText(renamed)).toBeVisible();
    await expect(page.getByRole("list", { name: "Projects", exact: true })).not.toContainText(
      renamed,
    );

    await page.goto("/settings/projects");
    await archived.getByText(renamed).click();
    await page.getByRole("button", { name: "Restore project" }).click();
    await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();
  } finally {
    // Closed and archived, so no later run or parallel worker finds it open or in the switcher.
    const calls = api(admin.ctx);
    if (started)
      await calls.post(`${started.casePath}/close-case`, { reason: `E2E ${run}` }).catch(() => {});
    const read: { items: { id: string; slug: string; archived_at: string | null }[] } =
      await calls.get("/api/v1/projects?limit=200");
    const left = read.items.find((p) => p.slug === slug);
    if (left) await calls.post(`/api/v1/projects/${left.id}/archive`).catch(() => {});
    await admin.ctx.dispose();
  }
});

test("a member who administers nothing has no settings", async ({ page, playwright, baseURL }) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  try {
    await page.goto("/work");
    await openSidebar(page);
    const main = page.getByRole("navigation", { name: "Main" });
    await expect(main.getByRole("link", { name: "My work" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await page.goto("/settings/members");
    await expect(page.getByText("Settings are for administrators")).toBeVisible();
    await page.getByRole("link", { name: "Back to my work" }).click();
    await expect(page).toHaveURL("/work");
  } finally {
    await requester.ctx.dispose();
  }
});
