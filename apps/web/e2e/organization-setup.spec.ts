import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { organizationSlug, requireService } from "./support/env.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { message, search } from "./support/mailpit.ts";
import { pollOptions } from "./support/poll.ts";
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
