import type { Locator, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, toast } from "./support/page.ts";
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
/** A member's focusable line in the Removed group, where a removal lands focus (D-1). */
const removedLine = (page: Page, email: string) =>
  page
    .getByRole("list", { name: "Removed members" })
    .locator('[id^="member-"][id$="-line"]')
    .filter({ hasText: email });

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

/**
 * Runs `task` on Members filtered to a member invited for the test as Requester in Purchasing,
 * with their row, and removes them after.
 */
async function withPat(
  page: Page,
  admin: SignedIn,
  task: (pat: { email: string; name: string }, row: Locator) => Promise<void>,
) {
  const run = marker();
  const pat = await invitedRequester(admin, run);
  try {
    await page.goto(`/settings/members?q=${run}`);
    await task(pat, rows(page).filter({ hasText: pat.email }));
  } finally {
    await removeIfLeft(admin, [pat.email]);
  }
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
    await expectNoAxeViolations(page);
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
    await expectNoAxeViolations(page);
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
  await withPat(page, admin, async (pat, row) => {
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
    await expectNoAxeViolations(page);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(row).toContainText("Requester · Purchasing");
  });
});

test("removing someone takes 3 presses and says first what it changes", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  await withPat(page, admin, async (pat, row) => {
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
    await expect(removedLine(page, pat.email)).toBeFocused();
  });
});

/** Runs `task` on the page of a member invited for the test, opened from their row. */
async function onPatsPage(
  page: Page,
  admin: SignedIn,
  task: (pat: { email: string; name: string }) => Promise<void>,
) {
  await withPat(page, admin, async (pat, row) => {
    await row.getByRole("link", { name: pat.name }).click();
    await expect(page.getByRole("heading", { level: 1, name: pat.name })).toBeVisible();
    await task(pat);
  });
}

test("removing someone from their own page lands on Members with focus on their row under Removed", async ({
  page,
  signedIn,
}) => {
  await onPatsPage(page, await signedIn("admin"), async (pat) => {
    await page.getByRole("button", { name: "Cancel invitation" }).click();
    const asked = page.getByRole("alertdialog");
    await asked.getByRole("button", { name: "Cancel invitation" }).click();
    await expect(page).toHaveURL(/\/settings\/members$/);
    await expect(removedLine(page, pat.email)).toBeFocused();
    // The landing is spent: a reload of the entry, or Back to it, opens the list as any other.
    await page.reload();
    await expect(removedLine(page, pat.email)).toBeVisible();
    await expect(removedLine(page, pat.email)).not.toBeFocused();
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: pat.name })).toBeVisible();
    await page.goForward();
    await expect(removedLine(page, pat.email)).toBeVisible();
    await expect(removedLine(page, pat.email)).not.toBeFocused();
  });
});

test("removing an active member names the open cases waiting on them before it acts", async ({
  page,
  signedIn,
}) => {
  // The reviewer is an active member (the worker's Organization signs them in once), whom Remove,
  // not Cancel invitation, asks about.
  await signedIn("admin");
  await page.goto("/settings/members?q=reviewer");
  const row = rows(page).filter({ hasText: "reviewer@example.com" });
  if (!phone(page)) await row.hover();
  await row.getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const asked = page.getByRole("alertdialog");
  await expect(asked).toContainText(/can no longer sign in, and .*(open case|no open case)/);
  await expectNoAxeViolations(page);
  // Nothing is removed: the shared reviewer stays.
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
});

test("a member's page opens from their row and changes a role there", async ({
  page,
  signedIn,
}) => {
  await onPatsPage(page, await signedIn("admin"), async () => {
    await page.getByRole("button", { name: "Requester in Purchasing. Change role" }).click();
    await page.getByRole("menuitemradio", { name: /^Approver/ }).click();
    await expect(
      page.getByRole("button", { name: "Approver in Purchasing. Change role" }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test("by keys alone: inviting one person and changing a role", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // A phone has no keys to press.
  const admin = await signedIn("admin");
  const email = `${marker()}@example.com`;
  try {
    await page.goto("/settings/members");
    await expect(rows(page).first()).toBeVisible();
    await expectPresses(
      page,
      async () => {
        await page.locator("#main").focus();
        await page.keyboard.press("c");
        const form = page.getByRole("form", { name: "Invite people" });
        await expect(form.getByRole("textbox", { name: "Email addresses" })).toBeFocused();
        await page.keyboard.type(email);
        // To Name, then into the roles, where an arrow picks the next, Approver.
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await page.keyboard.press("ArrowDown");
        await expect(form.getByRole("radio", { name: /^Approver/ })).toBeChecked();
        // Into the places, where Space picks the first, Purchasing.
        await page.keyboard.press("Tab");
        await page.keyboard.press("Space");
        await page.keyboard.press("ControlOrMeta+Enter");
        await expect(toast(page, /^Invited .+ as Approver in Purchasing$/)).toBeVisible();
      },
      7,
    );
  } finally {
    await removeIfLeft(admin, [email]);
  }
  await withPat(page, admin, async (pat, row) => {
    // From the row, as j leaves it: Tab reaches its first chip (review R2-N3).
    await row.locator("> *").first().focus();
    await expectPresses(
      page,
      async () => {
        await page.keyboard.press("Tab");
        await expect(
          row.getByRole("button", { name: "Requester in Purchasing. Change role" }),
        ).toBeFocused();
        await page.keyboard.press("Enter");
        // The popover opens on the role held; Home reaches the first, Approver.
        await expect(page.getByRole("menuitemradio", { name: /^Requester/ })).toBeFocused();
        await page.keyboard.press("Home");
        await page.keyboard.press("Enter");
        await expect(toast(page, `${pat.name} is now Approver in Purchasing`)).toBeVisible();
      },
      4,
    );
    await expect(
      row.getByRole("button", { name: "Approver in Purchasing. Change role" }),
    ).toBeFocused();
  });
});

test("changing your own administration away asks first", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/members?q=admin%40example.com");
  const row = rows(page).filter({ hasText: "admin@example.com" });
  await row.getByRole("button", { name: "Admin across the organization. Change role" }).click();
  await page.getByRole("menuitemradio", { name: /^Viewer/ }).click();
  const asked = page.getByRole("alertdialog");
  await expect(asked).toContainText("you cannot change it back yourself");
  await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectNoAxeViolations(page);
  // The shared administrator stays one.
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await expect(row).toContainText("Admin · Organization");
  // Project admin across the organization manages no one's grants there either (review R2-B1).
  await row.getByRole("button", { name: "Admin across the organization. Change role" }).click();
  await page.getByRole("menuitemradio", { name: /^Project admin/ }).click();
  await expect(asked).toContainText("you cannot change it back yourself");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await expect(row).toContainText("Admin · Organization");
});

test("on a phone, Back closes a role's sheet and stays on Members", { tag: "@phone" }, async ({
  page,
  signedIn,
}) => {
  // The sheet is a phone's.
  const admin = await signedIn("admin");
  await withPat(page, admin, async (_pat, row) => {
    const url = page.url();
    await row.getByRole("button", { name: "Requester in Purchasing. Change role" }).click();
    await expect(page.getByRole("dialog", { name: "Role in Purchasing" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog", { name: "Role in Purchasing" })).toHaveCount(0);
    expect(page.url()).toBe(url);
  });
});

test("dark mode: Members, a role's popover, the invite with a refused address, a member's page and New project pass axe", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  await page.emulateMedia({ colorScheme: "dark" });
  await withPat(page, admin, async (pat, row) => {
    await expect(row).toBeVisible();
    await expectNoAxeViolations(page);
    await row.getByRole("button", { name: "Requester in Purchasing. Change role" }).click();
    await expect(page.getByRole("menuitemradio", { name: /^Requester/ })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.keyboard.press("Escape");
    await page.goto("/settings/members?invite=true");
    const form = page.getByRole("form", { name: "Invite people" });
    await form.getByRole("textbox", { name: "Email addresses" }).fill("admin@example.com");
    await form.getByRole("radio", { name: /^Viewer/ }).click();
    await form.getByRole("radio", { name: "Purchasing" }).click();
    await form.getByRole("button", { name: "Send invite" }).click();
    await expect(form.getByText(/is already a member/)).toBeVisible();
    await expectNoAxeViolations(page);
    await page.goto(`/settings/members?q=${encodeURIComponent(pat.email)}`);
    await rows(page).first().getByRole("link", { name: pat.name }).click();
    await expect(page.getByRole("heading", { level: 1, name: pat.name })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.goto("/settings/projects");
    await page.getByRole("button", { name: "New project" }).click();
    await expect(page.getByRole("group", { name: "Start from" })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test("the row's menu changes a role too, its popover or sheet opening once the menu has closed", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  await withPat(page, admin, async (pat, row) => {
    if (!phone(page)) await row.hover();
    await row.getByRole("button", { name: `Actions for ${pat.name}` }).click();
    await page.getByRole("menuitem", { name: "Change Requester in Purchasing…" }).click();
    await expect(page.getByRole("menu")).toHaveCount(1);
    const roles = page.getByRole("menu", { name: "Roles in Purchasing" });
    await expect(roles).toBeVisible();
    await roles.getByRole("menuitemradio", { name: /^Viewer/ }).click();
    await expect(toast(page, `${pat.name} is now Viewer in Purchasing`)).toBeVisible();
  });
});

test("on a phone, after a role is changed or removed from its sheet, one Back leaves Members and a member's page", {
  tag: "@phone",
}, async ({ page, signedIn }) => {
  // The sheet is a phone's.
  const admin = await signedIn("admin");
  await withPat(page, admin, async (pat, row) => {
    // Members, reached from My work: a change from the sheet leaves no entry of it (review R3-S1).
    await page.goto("/work");
    await page.goto(`/settings/members?q=${encodeURIComponent(pat.email)}`);
    await row.getByRole("button", { name: "Requester in Purchasing. Change role" }).click();
    await page.getByRole("menuitemradio", { name: /^Viewer/ }).click();
    await expect(toast(page, `${pat.name} is now Viewer in Purchasing`)).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Role in Purchasing" })).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/work(\?|$)/);
    // Remove role from the sheet, the same.
    await page.goto(`/settings/members?q=${encodeURIComponent(pat.email)}`);
    await row.getByRole("button", { name: "Viewer in Purchasing. Change role" }).click();
    await page.getByRole("menuitem", { name: "Remove role" }).click();
    await expect(toast(page, `Revoked Viewer in Purchasing from ${pat.name}`)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/work(\?|$)/);
    // On the member's page too, by its "+ Role".
    await page.goto(`/settings/members?q=${encodeURIComponent(pat.email)}`);
    await row.getByRole("link", { name: pat.name }).click();
    await expect(page.getByRole("heading", { level: 1, name: pat.name })).toBeVisible();
    await page.getByRole("button", { name: `Add a role to ${pat.name}` }).click();
    await page.getByRole("menuitem", { name: "Purchasing" }).click();
    await page.getByRole("menuitemradio", { name: /^Requester/ }).click();
    await expect(toast(page, `Granted Requester in Purchasing to ${pat.name}`)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/settings\/members(\?|$)/);
  });
});
