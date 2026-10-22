import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, phone } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// A record's place in the list it was opened from, the record page's keys, its order on a phone,
// New record's form, and Party's attributes as the organization's (wave 7, OR-8, OR-9, OBJ-X3,
// OBJ-X4, OBJ-X5), in a project of the test's own.

test("a record opened from a searched list says where it stands, and J and K step through the list", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Steps ${run}`);
  try {
    const objects = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const objectId = objects.items.find((o) => o.slug === "purchase-request")?.id;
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
    expect(await axe(page)).toEqual([]);

    await page.keyboard.press("j");
    await expect(heading).toHaveText(`Chairs 3 ${run}`);
    await expect(heading).toBeFocused();
    await expect(page.getByRole("button", { name: "Next record" })).toBeDisabled();
    await page.keyboard.press("k");
    await page.keyboard.press("k");
    await expect(heading).toHaveText(`Chairs 1 ${run}`);
    await expect(page.getByRole("button", { name: "Previous record" })).toBeDisabled();

    // Back goes to the list, since a step replaces the record's entry.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/objects/purchase-request\\?q=${run}$`));

    // Opened by its address, a record has no list to step through.
    await page.goto(`/projects/${slug}/objects/purchase-request`);
    await page.getByRole("link", { name: new RegExp(`^Chairs 3 ${run}`) }).click();
    const address = page.url();
    // A visit by the address alone: a fresh entry, not a reload, which keeps its entry's list.
    await page.goto("about:blank");
    await page.goto(address);
    await expect(heading).toHaveText(`Chairs 3 ${run}`);
    await expect(page.getByRole("button", { name: "Next record" })).toHaveCount(0);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the record page's keys edit, comment, and invite, and the help lists them", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "keys are for a keyboard");
  await signedIn("admin");
  const run = marker();
  await page.goto("/projects/purchasing/objects/party");
  await page.getByRole("button", { name: "New party" }).click();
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
});

test("on a phone a record's cases come before its history, and its comments last", async ({
  page,
  signedIn,
}) => {
  test.skip(!phone(page), "the order below 1280 px");
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Phone order ${run}`);
  try {
    const started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await page.getByRole("link", { name: `Northwind ${run}`, exact: true }).click();
    const top = async (name: string) =>
      (await page.getByRole("heading", { level: 2, name, exact: true }).boundingBox())?.y ?? 0;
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

test("New record leads with the name, keeps a draft on Escape, makes several with Create more, and Discard asks first", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  const run = marker();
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
  expect(await axe(page)).toEqual([]);

  // Escape keeps what was typed for the next New record.
  await name.fill(`Kept ${run}`);
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
  await open();
  await expect(name).toHaveValue(`Kept ${run}`);

  // Discard asks first, then empties the form.
  await form.getByRole("button", { name: "Discard" }).click();
  await form
    .getByRole("group", { name: "Discard" })
    .getByRole("button", { name: "Discard" })
    .click();
  await expect(name).toHaveValue("");

  // Create more keeps the form open, empty, and says which was made.
  await form.getByRole("checkbox", { name: "Create more" }).check();
  await name.fill(`First ${run}`);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
  await expect(form.getByRole("status")).toContainText(`Created First ${run}`);
  await expect(name).toHaveValue("");
  await expect(name).toBeFocused();
  await name.fill(`Second ${run}`);
  await form.getByRole("button", { name: "Create record" }).click();
  await expect(form.getByRole("link", { name: `Second ${run}` })).toBeVisible();
  await form.getByRole("link", { name: `Second ${run}` }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Second ${run}`);
});

test("Party's attributes say it is the organization's, under the organization", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/projects/purchasing/objects/party/attributes");
  await expect(
    page.getByText(
      "Parties are shared by every project in Example. Changes here apply everywhere.",
    ),
  ).toBeVisible();
  if (!phone(page))
    await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText("Example");
  expect(await axe(page)).toEqual([]);
});
