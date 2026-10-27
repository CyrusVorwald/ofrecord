import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openSidebar, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

// Wave 7, daily walkthrough slice D (D-5, D-10, D-16): away is a dialog from the user menu, five
// presses with the last delegate offered, never chosen for them (EF-3; owner ruling on review S7),
// and the delegate is told, when it starts and when the person is back.

test("user menu, Away…, a preset and Delegate set the reader away; the delegate is told, and told again when they are back", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const admin = await person("admin");
  const reviewer = await person("reviewer");
  const project = await projectWithTemplate(admin.ctx, `Away ${run}`);
  try {
    // A person of each width's own, so the desktop and phone runs, side by side, never end each
    // other's delegations: Riley at desktop, Avery on a phone.
    const me = phone(page)
      ? { user: "admin", email: "admin@example.com", name: "Avery Admin" }
      : { user: "requester", email: "requester@example.com", name: "Riley Requester" };
    await grantRole(admin.ctx, me.email, "Approver", project.id);
    await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
    const riley = await signedIn(me.user);
    // Nothing left in force from an earlier run.
    type Row = { id: string; project_id: string; from_actor_id: string; standing: string };
    const mine = await api(riley.ctx).get<{ actor: { id: string } }>("/api/v1/whoami");
    const rows: Row[] = [];
    for (let cursor: string | null = ""; cursor !== null; ) {
      const got: { items: Row[]; next_cursor: string | null } = await api(riley.ctx).get(
        `/api/v1/delegations?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      rows.push(...got.items);
      cursor = got.next_cursor;
    }
    for (const d of rows)
      if (
        d.from_actor_id === mine.actor.id &&
        (d.standing === "in_force" || d.standing === "scheduled")
      )
        await api(riley.ctx).post(
          `/api/v1/projects/${d.project_id}/delegations/${d.id}/revoke`,
          {},
        );
    // Rowan covered for Riley before: the dialog suggests Rowan again (the last delegate).
    const rowan = await api(reviewer.ctx).get<{ actor: { id: string } }>("/api/v1/whoami");
    const before = await api(riley.ctx).post<{ id: string }>(
      `/api/v1/projects/${project.id}/delegations`,
      {
        to_actor_id: rowan.actor.id,
        requirement_kinds: ["approval"],
        ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      },
    );
    await api(riley.ctx).post(`/api/v1/projects/${project.id}/delegations/${before.id}/revoke`, {});

    await page.goto("/work");
    await openSidebar(page);
    const menu = page.getByRole("button", { name: new RegExp(me.name) });
    await expectPresses(
      page,
      async () => {
        await menu.click();
        await page.getByRole("menuitem", { name: "Away…" }).click();
        const dialog = page.getByRole("dialog", { name: "Away" });
        // On a phone, the sidebar's sheet is closed under it (D-10).
        await expect(page.getByRole("dialog", { name: "Sidebar" })).toHaveCount(0);
        const who = dialog.getByRole("combobox", { name: "Who decides for you" });
        await expect(who).toHaveValue("");
        expect(await axe(page)).toEqual([]);
        await dialog
          .getByRole("option", { name: /^End of (this|next) week/ })
          .first()
          .click();
        await dialog.getByRole("button", { name: "Use Rowan Reviewer" }).click();
        await expect(who).toHaveValue(rowan.actor.id);
        await expect(dialog).toContainText(`Rowan Reviewer decides your`);
        await dialog.getByRole("button", { name: "Delegate" }).click();
      },
      5,
    );
    await expect(toast(page, /^Away until .+\. Rowan Reviewer decides for you\.$/)).toBeVisible();
    await openSidebar(page);
    await expect(menu).toContainText("Away until");

    // Rowan's Inbox says so, a row of its own.
    const told = await api(reviewer.ctx).get<{ items: { main: { reason: string } }[] }>(
      "/api/v1/inbox?kinds=delegated",
    );
    expect(told.items.map((r) => r.main.reason)).toContainEqual(
      expect.stringMatching(new RegExp(`^${me.name} is away until .+\\. You decide their `)),
    );

    // I'm back, then Undo: the delegation stands again and Rowan is never told it ended, since
    // the news waits out the Undo window and Undo withdraws it (review B1).
    const backWords = `${me.name} is back. Their decisions return to them.`;
    const backNews = async () =>
      (
        await api(reviewer.ctx).get<{ items: { id: string; main: { reason: string } }[] }>(
          "/api/v1/inbox?kinds=delegation_ended",
        )
      ).items
        .filter((r) => r.main.reason === backWords)
        .map((r) => r.id);
    const toldBefore = new Set(await backNews());
    const ended = async () => (await backNews()).filter((id) => !toldBefore.has(id));
    await menu.click();
    await page.getByRole("menuitem", { name: "I'm back" }).click();
    const said = toast(page, "You are back. Your delegations ended.");
    await expect(said).toBeVisible();
    await said.getByRole("button", { name: "Undo" }).click();
    await openSidebar(page);
    await expect(menu).toContainText("Away until");
    // Once Undo's delegation is made again, the held news is withdrawn and never listed.
    await expect.poll(ended).toEqual([]);

    await menu.click();
    await page.getByRole("menuitem", { name: "I'm back" }).click();
    await expect(toast(page, "You are back. Your delegations ended.")).toBeVisible();
    await expect.poll(async () => (await ended()).length).toBe(1);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("the away dialog opens on Until, and its link to the full form closes it", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "The same dialog; one width is enough for this.");
  await signedIn("approver");
  await page.goto("/work");
  await page.getByRole("button", { name: /Ada Approver/ }).click();
  await page.getByRole("menuitem", { name: "Away…" }).click();
  const dialog = page.getByRole("dialog", { name: "Away" });
  await expect(dialog.getByRole("combobox", { name: "Until" })).toBeFocused();
  await dialog.getByRole("link", { name: "Change what they decide…" }).click();
  await expect(page).toHaveURL(/\/settings\/delegations/);
  await expect(dialog).toHaveCount(0);
});
