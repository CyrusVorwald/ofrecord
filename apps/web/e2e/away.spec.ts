import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, openSidebar, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

// Wave 7, daily walkthrough slice D (D-5, D-10, D-16): away is a dialog from the user menu, five
// presses with the last delegate offered, never chosen for them (EF-3; the coordinator under the owner's "do as you recommend"),
// and the delegate is told, when it starts and when the person is back.

test("user menu, Away…, a preset and Delegate set the reader away; the delegate is told, and told again when they are back", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const admin = await person("admin");
  const project = await projectWithTemplate(admin.ctx, `Away ${run}`);
  // A person of each width's own, and one no other spec delegates from, so the desktop and phone
  // runs side by side, and the other specs, never end each other's delegations (review R2-S6):
  // Avery at desktop, delegating to Rowan; Rowan on a phone, delegating to Ada.
  const [me, them] = phone(page)
    ? [
        { user: "reviewer", email: "reviewer@example.com", name: "Rowan Reviewer" },
        { user: "approver", email: "approver@example.com", name: "Ada Approver" },
      ]
    : [
        { user: "admin", email: "admin@example.com", name: "Avery Admin" },
        { user: "reviewer", email: "reviewer@example.com", name: "Rowan Reviewer" },
      ];
  const self = await signedIn(me.user);
  const delegate = await person(them.user);
  type Row = { id: string; project_id: string; from_actor_id: string; standing: string };
  const myId = (await api(self.ctx).get<{ actor: { id: string } }>("/api/v1/whoami")).actor.id;
  /** The reader's own delegations in force or ahead, every page of them. */
  const standing = async () => {
    const found: Row[] = [];
    for (let cursor: string | null = ""; cursor !== null; ) {
      const got: { items: Row[]; next_cursor: string | null } = await api(self.ctx).get(
        `/api/v1/delegations?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      found.push(...got.items);
      cursor = got.next_cursor;
    }
    return found.filter(
      (d) => d.from_actor_id === myId && (d.standing === "in_force" || d.standing === "scheduled"),
    );
  };
  // Only what this test makes is ended at its end; anything else is left as it was.
  const before = new Set((await standing()).map((d) => d.id));
  try {
    await grantRole(admin.ctx, me.email, "Approver", project.id);
    await grantRole(admin.ctx, them.email, "Finance", project.id);
    // The delegate covered for the reader before: the dialog suggests them again.
    const theirs = await api(delegate.ctx).get<{ actor: { id: string } }>("/api/v1/whoami");
    const earlier = await api(self.ctx).post<{ id: string }>(
      `/api/v1/projects/${project.id}/delegations`,
      {
        to_actor_id: theirs.actor.id,
        requirement_kinds: ["approval"],
        ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      },
    );
    await api(self.ctx).post(`/api/v1/projects/${project.id}/delegations/${earlier.id}/revoke`, {});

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
        await expectNoAxeViolations(page);
        await dialog
          .getByRole("option", { name: /^End of (this|next) week/ })
          .first()
          .click();
        await dialog.getByRole("button", { name: `Use ${them.name}` }).click();
        await expect(who).toHaveValue(theirs.actor.id);
        await expect(dialog).toContainText(`${them.name} decides your`);
        // The server's answer, however long a loaded machine takes, not a fixed wait (review R3-S2).
        const [answered] = await Promise.all([
          page.waitForResponse(
            (r) =>
              /\/delegations$/.test(new URL(r.url()).pathname) && r.request().method() === "POST",
            { timeout: 60_000 },
          ),
          dialog.getByRole("button", { name: "Delegate" }).click(),
        ]);
        expect(answered.ok()).toBe(true);
      },
      5,
    );
    await expect(
      toast(page, new RegExp(`^Away until .+\\. ${them.name} decides for you\\.$`)),
    ).toBeVisible();
    await openSidebar(page);
    await expect(menu).toContainText("Away until");

    // The delegate's Inbox says so, a row of its own.
    const told = await api(delegate.ctx).get<{ items: { main: { reason: string } }[] }>(
      "/api/v1/inbox?kinds=delegated",
    );
    expect(told.items.map((r) => r.main.reason)).toContainEqual(
      expect.stringMatching(new RegExp(`^${me.name} is away until .+\\. You decide their `)),
    );

    // I'm back, then Undo: the delegation stands again and the delegate is never told it ended, since
    // the news waits out the Undo window and Undo withdraws it (review B1).
    const backWords = `${me.name} is back. Their decisions return to them.`;
    const backNews = async () =>
      (
        await api(delegate.ctx).get<{ items: { id: string; main: { reason: string } }[] }>(
          "/api/v1/inbox?kinds=delegation_ended",
        )
      ).items
        .filter((r) => r.main.reason === backWords)
        .map((r) => r.id);
    const toldBefore = new Set(await backNews());
    const ended = async () => (await backNews()).filter((id) => !toldBefore.has(id));
    await menu.click();
    await page.getByRole("menuitem", { name: "I'm back" }).click();
    // Exactly, so the "Undone: …" toast of the same words never matches too (review R3-S2).
    const backSaid = /^You are back\. Your delegations ended\.$/;
    const said = toast(page, backSaid);
    await expect(said).toBeVisible();
    // On a phone the sheet stepped aside: focus is back on what opened it (review R2-N6).
    if (phone(page))
      await expect(page.locator('[data-slot="sidebar-trigger"]').first()).toBeFocused();
    await said.getByRole("button", { name: "Undo" }).click();
    await openSidebar(page);
    await expect(menu).toContainText("Away until");
    // Once Undo's delegation is made again, the held news is withdrawn and never listed.
    await expect.poll(ended).toEqual([]);

    await menu.click();
    await page.getByRole("menuitem", { name: "I'm back" }).click();
    await expect(toast(page, backSaid)).toBeVisible();
    // Listed once the 30-second window has passed, never before (review R2-S1).
    expect(await ended()).toEqual([]);
    await expect.poll(async () => (await ended()).length, { timeout: 45_000 }).toBe(1);
  } finally {
    for (const d of await standing())
      if (!before.has(d.id))
        await api(self.ctx).post(`/api/v1/projects/${d.project_id}/delegations/${d.id}/revoke`, {});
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
