import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { archiveParties, listCount, partyObjectId } from "./support/records.ts";

// A record's place in the list it was opened from, the record page's keys, its order on a phone,
// New record's form, and Party's attributes as the organization's (wave 7, OR-8, OR-9, OBJ-X3,
// OBJ-X4, OBJ-X5), in a project of the test's own.

test("a record opened from a searched list says where it stands, and J and K step through the list", async ({
  page,
  signedIn,
}) => {
  const run = marker();
  const admin = await signedIn("admin");
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Steps ${run}`);
  try {
    const calls = api(admin.ctx);
    const { items } = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const objectId = items.find((o) => o.slug === "purchase-request")?.id;
    for (const n of [1, 2, 3])
      await calls.post("/api/v1/records", {
        object_id: objectId,
        values: {
          item: `Chairs ${n} ${run}`,
          amount: { amount: String(n), currency: "USD" },
          vendor: `Vendor ${n}`,
        },
      });
    await page.goto(`/projects/${slug}/objects/purchase-request?q=${run}`);
    await page.getByRole("link", { name: new RegExp(`^Chairs 2 ${run}`) }).click();
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(`Chairs 2 ${run}`);
    // The address is the record's own; the list rides with it.
    expect(new URL(page.url()).search).toBe("");
    if (!phone(page)) await expect(page.getByText("2 of 3 in Purchase requests")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next record" })).toBeEnabled();
    await expectNoAxeViolations(page);

    // The list runs last changed first (5.5): 3, 2, 1.
    await page.keyboard.press("j");
    await expect(heading).toHaveText(`Chairs 1 ${run}`);
    await expect(heading).toBeFocused();
    await expect(page.getByRole("button", { name: "Next record" })).toBeDisabled();
    await page.keyboard.press("k");
    await page.keyboard.press("k");
    await expect(heading).toHaveText(`Chairs 3 ${run}`);
    await expect(page.getByRole("button", { name: "Previous record" })).toBeDisabled();

    // Renamed out of the searched list, the record keeps its neighbours, and J still steps (S3).
    await page.getByRole("button", { name: /^Item: / }).click();
    const item = page.getByRole("textbox", { name: "Item" });
    await item.fill("Renamed one");
    await item.press("Enter");
    await expect(heading).toHaveText("Renamed one");
    await heading.focus();
    await page.keyboard.press("j");
    await expect(heading).toHaveText(`Chairs 2 ${run}`);

    // Back goes to the list, since a step replaces the record's entry.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/objects/purchase-request\\?q=${run}$`));

    // Opened by its address, a record has no list to step through.
    await page.goto(`/projects/${slug}/objects/purchase-request`);
    await page.getByRole("link", { name: new RegExp(`^Chairs 2 ${run}`) }).click();
    const address = page.url();
    // A visit by the address alone: a fresh entry, not a reload, which keeps its entry's list.
    await page.goto("about:blank");
    await page.goto(address);
    await expect(heading).toHaveText(`Chairs 2 ${run}`);
    await expect(page.getByRole("button", { name: "Next record" })).toHaveCount(0);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the record page's keys edit, comment, and invite, and the help lists them", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // keys are for a keyboard.
  const admin = await signedIn("admin");
  const run = marker();
  try {
    await page.goto("/projects/purchasing/objects/party");
    // The header's New party; an empty list offers one of its own too.
    await page.locator("#new-record").click();
    await page.getByRole("textbox", { name: "Name" }).fill(`Keyed ${run}`);
    await page.getByRole("button", { name: "Create record" }).click();
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(`Keyed ${run}`);

    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    for (const action of ["Edit record", "Comment", "Invite someone"])
      await expect(help.getByRole("listitem").filter({ hasText: action })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);

    await page.keyboard.press("e");
    await expect(page.getByRole("button", { name: /^Name: / })).toBeFocused();
    await page.keyboard.press("Escape");
    await heading.focus();
    await page.keyboard.press("m");
    await expect(page.getByRole("textbox", { name: "Comment" })).toBeFocused();
    await page.keyboard.press("Escape");
    await heading.focus();
    await page.keyboard.press("i");
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
  } finally {
    await archiveParties(admin.ctx, await partyObjectId(admin.ctx), run);
  }
});

test("on a phone a record's cases come before its history, and its comments last", {
  tag: "@phone",
}, async ({ page, signedIn }) => {
  // the order below 1280 px.
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Phone order ${run}`);
  try {
    const started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await page.getByRole("link", { name: `Northwind ${run}`, exact: true }).click();
    // Cases says how many beside its name (RL-15).
    const top = async (name: string) =>
      (
        await page
          .getByRole("heading", { level: 2, name: new RegExp(`^${name}( \\d+)?$`) })
          .boundingBox()
      )?.y ?? 0;
    await expect(page.getByRole("heading", { level: 2, name: "Cases" })).toBeVisible();
    const [details, cases, history, comments] = [
      await top("Details"),
      await top("Cases"),
      await top("History"),
      await top("Comments"),
    ];
    expect(details).toBeLessThan(cases);
    expect(cases).toBeLessThan(history);
    expect(history).toBeLessThan(comments);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("New record leads with the name, keeps a draft on Escape, makes several with Create more, and Discard asks first", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // Several creates and a reload that waits for the draft's save.
  test.setTimeout(90_000);
  // The draft is the admin's own on Parties, which a phone run at once would share.
  // one admin's draft, which the desktop run holds.
  const admin = await signedIn("admin");
  const run = marker();
  try {
    // A draft an earlier run left is cleared, so the form opens empty.
    await api(admin.ctx).post("/api/v1/unsent-texts", {
      object_id: await partyObjectId(admin.ctx),
      place: "new",
      body: "",
    });
    await page.goto("/projects/purchasing/objects/party");
    // The bar's New party; a phone also offers one in the corner.
    const open = () => page.locator("#new-record").click();
    const form = page.getByRole("form", { name: "New party" });
    const name = form.getByRole("textbox", { name: "Name" });
    await open();
    await expect(name).toBeFocused();
    // Name is required; the rest wait under More fields.
    await expect(form.getByText("More fields (5)")).toBeVisible();
    await expect(form.getByRole("textbox", { name: /Email/ })).toBeHidden();
    await form.getByRole("button", { name: "Create record" }).click();
    await expect(form.getByText("Name is required.")).toBeVisible();
    await expect(name).toBeFocused();
    await expectNoAxeViolations(page);

    // Escape keeps what was typed for the next New record, on the server: a reload keeps it too (S4).
    await name.fill(`Kept ${run}`);
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await open();
    await expect(name).toHaveValue(`Kept ${run}`);
    await page.keyboard.press("Escape");
    // Closing sends what was typed at once; the page read again opens New record with it.
    await page.reload();
    await open();
    await expect(name).toHaveValue(`Kept ${run}`, { timeout: 15_000 });
    await page.keyboard.press("Escape");
    await open();

    // Discard asks first, then empties the form.
    await form.getByRole("button", { name: "Discard" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
    await expect(name).toHaveValue("");

    // Create more keeps the form open, empty, folded fields too (N10), and says which was made.
    await form.getByRole("checkbox", { name: "Create more" }).check();
    await name.fill(`First ${run}`);
    await form.getByRole("button", { name: "More fields (5)" }).click();
    const email = form.getByRole("textbox", { name: /^Email/ });
    await email.fill(`first.${run}@example.com`);
    await name.focus();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await expect(form.getByRole("status")).toContainText(`Created First ${run}`);
    await expect(name).toHaveValue("");
    await expect(name).toBeFocused();
    await expect(email).toHaveValue("");
    await name.fill(`Second ${run}`);
    // The first create settles, its lists read again, before the next is sent.
    await expect(form.getByRole("button", { name: "Create record" })).toBeEnabled();
    await form.getByRole("button", { name: "Create record" }).click();
    await expect(form.getByRole("link", { name: `Second ${run}` })).toBeVisible();
    await form.getByRole("link", { name: `Second ${run}` }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Second ${run}`);
  } finally {
    await archiveParties(admin.ctx, await partyObjectId(admin.ctx), run);
  }
});

test("Party's attributes say it is the organization's, under the organization", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/projects/purchasing/objects/party/attributes");
  // The web app's copy, which its stories hold: here, whose they are.
  await expect(page.getByText(/^Parties are shared by every project in Example\./)).toBeVisible();
  if (!phone(page))
    await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText("Example");
  await expectNoAxeViolations(page);
});

test("New record opens over the list, which does not move, and Escape hands focus back to New", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  // A Party of the test's own, so the list has rows and their count: the browser tests' database
  // is seeded without the demo's, and another test's Party is there only while that test runs.
  const run = marker();
  const parties = await partyObjectId(admin.ctx);
  await api(admin.ctx).post("/api/v1/records", {
    object_id: parties,
    values: { name: `Listed party ${run}` },
  });
  try {
    await page.goto("/projects/purchasing/objects/party");
    const count = listCount(page, /^\d+ part(y|ies)$/);
    await expect(count).toBeVisible();
    const before = await count.boundingBox();
    await page.locator("#new-record").click();
    const dialog = page.getByRole("dialog", { name: "New party" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
    // The list stays where it was: the form is a dialog, a sheet on a phone (CT-3, ST-1).
    expect(await count.boundingBox()).toEqual(before);
    await expectNoAxeViolations(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#new-record")).toBeFocused();
  } finally {
    await archiveParties(admin.ctx, parties, run);
  }
});
