import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import type { SignedIn } from "./support/session.ts";
import { boxOf, expectInPlace } from "./support/stability.ts";

/**
 * The admin walkthrough's Members, slice A (wave 7): invite one in 4 presses (Invite, the role,
 * the project of three, Send); a batch with one refused address invites no one and says why on
 * its chip; a role changes in 2 presses (its chip, the new role); a removal takes 3 presses and
 * says first what it changes. The table's first row never moves while any of it opens. Desktop and
 * phone.
 */

type Members = {
  items: { id: string; email: string; status: string; display_name: string }[];
  next_cursor: string | null;
};
type Projects = { items: { id: string; name: string }[] };
type Roles = { items: { id: string; name: string }[] };

/** The members' rows, and the first one, whose place is held while layers open over it. */
const rows = (page: Page) => page.locator('li[id^="member-"]');

async function memberByEmail(admin: SignedIn, email: string) {
  let cursor: string | null = null;
  do {
    const read: Members = await api(admin.ctx).get(
      `/api/v1/members?limit=200${cursor ? `&cursor=${cursor}` : ""}`,
    );
    const found = read.items.find((m) => m.email.toLowerCase() === email.toLowerCase());
    if (found) return found;
    cursor = read.next_cursor;
  } while (cursor);
  return undefined;
}

/** Removes what a test invited, so the shared demo's members do not grow. */
async function removeIfLeft(admin: SignedIn, emails: string[]) {
  for (const email of emails) {
    const left = await memberByEmail(admin, email);
    if (left && left.status !== "removed")
      await api(admin.ctx).post(`/api/v1/members/${left.id}/remove`);
  }
}

/** A member invited by the API as Requester in Purchasing, named for the run. */
async function invitedRequester(admin: SignedIn, run: string) {
  const calls = api(admin.ctx);
  const projects: Projects = await calls.get("/api/v1/projects");
  const roles: Roles = await calls.get("/api/v1/roles");
  const purchasing = projects.items.find((p) => p.name === "Purchasing");
  const requester = roles.items.find((r) => r.name === "Requester");
  const email = `${run}@example.com`;
  await calls.post("/api/v1/members", {
    email,
    display_name: `Pat ${run}`,
    grants: [{ role_id: requester?.id, project_id: purchasing?.id }],
  });
  return { email, name: `Pat ${run}` };
}

test("inviting one person takes 4 presses, and the table never moves", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const email = `${marker()}@example.com`;
  try {
    await page.goto("/settings/members");
    const first = rows(page).first();
    await expect(first).toBeVisible();
    const was = await boxOf(first);
    await expectPresses(
      page,
      async () => {
        await page.getByRole("button", { name: "Invite", exact: true }).click();
        const form = page.getByRole("form", { name: "Invite people" });
        await expectInPlace(first, was, "the first member, the invite dialog open");
        await form.getByRole("textbox", { name: "Email addresses" }).fill(email);
        // Nothing is chosen for the reader: the role and the project are theirs.
        await expect(form.getByRole("radio", { checked: true })).toHaveCount(0);
        await form.getByRole("radio", { name: /^Viewer/ }).click();
        await form.getByRole("radio", { name: "Purchasing" }).click();
        await form.getByRole("button", { name: "Send invite" }).click();
        await expect(toast(page, /^Invited .+ as Viewer in Purchasing$/)).toBeVisible();
      },
      4,
    );
    // Focus then moves to the new row, which may scroll the page to it.
    await expect(rows(page).filter({ hasText: email })).toContainText("Viewer · Purchasing");
    expect(await axe(page)).toEqual([]);
  } finally {
    await removeIfLeft(admin, [email]);
  }
});

test("a batch with one refused address invites no one and says why on its chip", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const fresh = `${marker()}@example.com`;
  try {
    await page.goto("/settings/members?invite=true");
    const form = page.getByRole("form", { name: "Invite people" });
    const to = form.getByRole("textbox", { name: "Email addresses" });
    // The administrator signed in, so their address is an active member's.
    await to.fill(`${fresh}, admin@example.com,`);
    await form.getByRole("radio", { name: /^Viewer/ }).click();
    await form.getByRole("radio", { name: "Purchasing" }).click();
    await form.getByRole("button", { name: "Send invites" }).click();
    const refused = form.getByRole("button", { name: "Remove admin@example.com" });
    await expect(refused).toHaveAccessibleDescription(
      /^admin@example\.com: .+ is already a member\. Grant them a role instead\.$/,
    );
    await expect(form).toBeVisible();
    expect(await memberByEmail(admin, fresh)).toBeUndefined();
    expect(await axe(page)).toEqual([]);
    // Taking the refused address off sends the rest.
    await refused.click();
    await form.getByRole("button", { name: "Send invite" }).click();
    await expect(toast(page, /^Invited .+ as Viewer in Purchasing$/)).toBeVisible();
    expect(await memberByEmail(admin, fresh)).toMatchObject({ status: "invited" });
  } finally {
    await removeIfLeft(admin, [fresh]);
  }
});

test("a role changes in 2 presses, waits for the server, and Undo changes it back", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const pat = await invitedRequester(admin, run);
  try {
    await page.goto(`/settings/members?q=${run}`);
    const row = rows(page).filter({ hasText: pat.email });
    const chip = row.getByRole("button", { name: "Requester in Purchasing. Change role" });
    await expect(chip).toBeVisible();
    const was = await boxOf(chip);
    await expectPresses(
      page,
      async () => {
        await chip.click();
        // By its id: a phone's sheet makes the page behind it hidden to roles.
        await expectInPlace(row.locator('[id^="role-chip-"]').first(), was, "the chip pressed");
        await page.getByRole("menuitemradio", { name: /^Approver/ }).click();
        await expect(toast(page, `${pat.name} is now Approver in Purchasing`)).toBeVisible();
      },
      2,
    );
    await expect(row).toContainText("Approver · Purchasing");
    await expect(row).not.toContainText("Requester · Purchasing");
    expect(await axe(page)).toEqual([]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row).toContainText("Requester · Purchasing");
  } finally {
    await removeIfLeft(admin, [pat.email]);
  }
});

test("removing someone takes 3 presses and says first what it changes", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const pat = await invitedRequester(admin, run);
  try {
    await page.goto(`/settings/members?q=${run}`);
    const row = rows(page).filter({ hasText: pat.email });
    await expect(row).toBeVisible();
    await expectPresses(
      page,
      async () => {
        if (!phone(page)) await row.hover();
        await row.getByRole("button", { name: `Actions for ${pat.name}` }).click();
        await page.getByRole("menuitem", { name: "Cancel invitation" }).click();
        const asked = page.getByRole("alertdialog");
        await expect(asked).toContainText("no longer signs them in");
        await asked.getByRole("button", { name: "Cancel invitation" }).click();
        await expect(toast(page, `Cancelled the invitation of ${pat.name}`)).toBeVisible();
      },
      3,
    );
    await expect(page.getByRole("heading", { name: /^Removed \d+$/ })).toBeFocused();
  } finally {
    await removeIfLeft(admin, [pat.email]);
  }
});

test("removing an active member names the open cases waiting on them before it acts", async ({
  page,
  person,
  signedIn,
}) => {
  // Signed in once, the reviewer is an active member, whom Remove (not Cancel invitation) asks about.
  await person("reviewer");
  await signedIn("admin");
  await page.goto("/settings/members?q=reviewer");
  const row = rows(page).filter({ hasText: "reviewer@example.com" });
  if (!phone(page)) await row.hover();
  await row.getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const asked = page.getByRole("alertdialog");
  await expect(asked).toContainText(/They can no longer sign in, and .*(open case|no open case)/);
  expect(await axe(page)).toEqual([]);
  // Nothing is removed: the shared reviewer stays.
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
});

test("a member's page opens from their row and changes a role there", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const pat = await invitedRequester(admin, run);
  try {
    await page.goto(`/settings/members?q=${run}`);
    await rows(page).filter({ hasText: pat.email }).getByRole("link", { name: pat.name }).click();
    await expect(page.getByRole("heading", { level: 1, name: pat.name })).toBeVisible();
    await page.getByRole("button", { name: "Requester in Purchasing. Change role" }).click();
    await page.getByRole("menuitemradio", { name: /^Approver/ }).click();
    await expect(
      page.getByRole("button", { name: "Approver in Purchasing. Change role" }),
    ).toBeVisible();
    expect(await axe(page)).toEqual([]);
  } finally {
    await removeIfLeft(admin, [pat.email]);
  }
});
