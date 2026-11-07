import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { delegateApprovals } from "./support/delegations.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { nextFrames, openSidebar } from "./support/page.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

/**
 * Wave 7, SA-1 and SET-X1: on Members, j then Enter twice revokes nothing, since Enter opens the
 * row's menu and never a control in the row; Shift with F10 opens the current row's menu too.
 */
test("Enter on a member opens its menu and never revokes", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // A phone has no keys to press.
  await signedIn("admin");
  // Other tests grant and revoke at once, so what this page sends is what is counted.
  const revokes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/role-grants")) revokes.push(r.url());
  });
  await page.goto("/settings/members");
  const lines = page.locator('li[id^="member-"] > :first-child');
  await lines.first().focus();
  await page.keyboard.press("j");
  await expect(lines.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Enter");
  await nextFrames(page);
  expect(revokes).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await lines.nth(1).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Add a role…" })).toBeVisible();
  await page.keyboard.press("Escape");
});

/**
 * While OfRecord's own meetings are paused (the profile's default), the Calendar page is listed
 * nowhere, and its address goes to Settings too, never to a dead page (clarity critique, settings).
 */
test("the Calendar page's address goes to Settings while meetings are paused", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/settings/calendar");
  await expect(page).toHaveURL(/\/settings(\/[a-z-]+)?$/);
  await expect(page).not.toHaveURL(/\/settings\/calendar/);
});

/**
 * Wave 7, SA-6: a member plans a delegation ahead, which waits; one in force today makes them away,
 * said under their name and in their menu, and I'm back revokes it, with Undo.
 */
test("a delegation planned ahead waits, and one in force today sets the reader away", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const admin = await person("admin");
  const projectName = `Away ${run}`;
  const project = await projectWithTemplate(admin.ctx, projectName);
  let ahead: string | undefined;
  try {
    await grantRole(admin.ctx, "requester@example.com", "Approver", project.id);
    await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
    await signedIn("requester");
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

    const delegate = async (starts: string | undefined, until: string) => {
      await page.goto("/settings/delegations");
      return delegateApprovals(page, {
        projectNames: [projectName],
        ...(starts ? { starts } : {}),
        until,
        reason: "Leave",
      });
    };

    ahead = await delegate(day(2), day(9));
    await expect(page.locator(`#delegation-${ahead}-row`)).toContainText(
      /^You delegated approvals to Rowan Reviewer from \d{1,2} \w+ \d{4} until/,
    );

    await delegate(undefined, day(5));
    await openSidebar(page);
    const menu = page.getByRole("button", { name: /Riley Requester/ });
    await expect(menu).toContainText("Away until");
    await menu.click();
    await expect(page.getByText(/Away until .*\. Rowan Reviewer decides for you\./)).toBeVisible();
    await page.getByRole("menuitem", { name: "I'm back" }).click();
    await expect(page.getByText("You are back. Your delegations ended.")).toBeVisible();
    // On a phone the sheet stepped aside so the toast's Undo is in reach; open it again to look.
    await openSidebar(page);
    await expect(menu).not.toContainText("Away until");
  } finally {
    // The one planned ahead would start in a later run's days; it ends with the test.
    if (ahead)
      await api(admin.ctx).post(`/api/v1/projects/${project.id}/delegations/${ahead}/revoke`, {});
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

/**
 * Wave 7, SA-6 (review S9): a leave across two projects, planned from tomorrow, is one row naming
 * both, waiting to start; revoking it ends both, and Undo makes them again together.
 */
test("a leave across two projects is one row, and revoking it ends both", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const admin = await person("admin");
  const names = [`Leave A ${run}`, `Leave B ${run}`];
  const projects = [];
  for (const name of names) projects.push(await projectWithTemplate(admin.ctx, name));
  let group: string | undefined;
  try {
    for (const p of projects) {
      await grantRole(admin.ctx, "requester@example.com", "Approver", p.id);
      await grantRole(admin.ctx, "reviewer@example.com", "Finance", p.id);
    }
    await signedIn("requester");
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    await page.goto("/settings/delegations");
    group = await delegateApprovals(page, { projectNames: names, starts: day(2), until: day(6) });
    const row = page.locator(`#delegation-${group}-row`);
    await expect(row).toContainText(/from \d{1,2} \w+ \d{4} until/);
    await expect(row).toContainText(names[0] as string);
    await expect(row).toContainText(names[1] as string);
    const listed = async () =>
      (
        await api(admin.ctx).get<{ items: { group_id: string | null; standing: string }[] }>(
          "/api/v1/delegations?limit=200",
        )
      ).items
        .filter((d) => d.group_id === group)
        .map((d) => d.standing);
    expect(await listed()).toEqual(["scheduled", "scheduled"]);
    await row.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: /^End your delegation/ }).click();
    await expect.poll(listed).toEqual(["revoked", "revoked"]);
  } finally {
    for (const p of projects) await cleanUp(admin.ctx, undefined, p.slug);
  }
});

/**
 * A form a section opens by its address (`?open`, `useAskedToOpen`) forgets the ask before it
 * opens: Cancel closes it on the section, Back with it open closes it and it does not open again,
 * and one Back more leaves the page for the one before (W7-overlap, review suggestion 23). Run at
 * every width, since the form's layer takes a history entry at each.
 */
const openedByAddress = async ({
  page,
  signedIn,
}: {
  page: Page;
  signedIn: (username: string) => Promise<unknown>;
}) => {
  await signedIn("admin");
  const dialog = page.getByRole("dialog", { name: "Add webhook" });
  for (const close of ["Cancel", "Back"] as const) {
    await page.goto("/settings/members");
    await page.goto("/settings/webhooks?open=true");
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/webhooks$/);
    if (close === "Cancel") await dialog.getByRole("button", { name: "Cancel" }).click();
    else await page.goBack();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/settings\/webhooks$/);
    await nextFrames(page);
    await expect(dialog).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL(/\/settings\/members$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
};
test(
  "a form opened by ?open closes by Cancel or Back, and one Back more leaves the page",
  {
    tag: "@desktop",
  },
  openedByAddress,
);
test(
  "a form opened by ?open closes by Cancel or Back when tapped, and one Back more leaves the page",
  {
    tag: ["@phone", "@touch"],
  },
  openedByAddress,
);
