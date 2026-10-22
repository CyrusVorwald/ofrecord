import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openPalette, phone } from "./support/page.ts";
import { cleanUp, grantRole, projectId, projectWithTemplate } from "./support/projects.ts";

// Starting a case from the purchase request's intake form, against the running app.

const list = "/projects/purchasing/cases";

test("a requester starts a case from the list's header and lands on it", async ({
  page,
  signedIn,
}) => {
  const requester = await signedIn("requester");
  const run = marker();
  await page.goto(list);
  await page.locator("#main header").getByRole("link", { name: "New case", exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/new$/);
  await expect(page.getByRole("heading", { name: "New case" })).toBeVisible();
  // What is bought comes first and names the case (OWN-4).
  const item = page.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  expect(await axe(page)).toEqual([]);

  // Sent empty, the server names each field that needs a value; focus goes to the first.
  await page.getByRole("button", { name: "Start case" }).click();
  await expect(item).toHaveAccessibleDescription(/Item is required\.$/);
  await expect(item).toBeFocused();
  const amount = page.getByRole("textbox", { name: "Amount" });
  await expect(amount).toHaveAccessibleDescription("USD Amount is required.");
  await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveAccessibleDescription(
    "Vendor is required.",
  );
  await expect(
    page.getByRole("textbox", { name: "Reason for the purchase" }),
  ).toHaveAccessibleDescription("Reason for the purchase is required.");
  expect(await axe(page)).toEqual([]);

  await item.fill(`Chairs ${run}`);
  await amount.fill("1,250.00");
  await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
  await page.getByRole("combobox", { name: "Category (optional)" }).selectOption("Equipment");
  await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
  await page.getByRole("button", { name: "Start case" }).click();

  // It opens on what it asks of the requester first.
  await expect(page).toHaveURL(
    /\/projects\/purchasing\/cases\/[0-9a-f-]{36}\?requirement=documents$/,
  );
  await expect(page.getByRole("heading", { level: 1, name: `Chairs ${run}` })).toBeVisible();
  const caseId = new URL(page.url()).pathname.split("/").pop() as string;
  const purchasing = await projectId(requester.ctx, "purchasing");
  const started = await api(requester.ctx).get<CaseDetail>(
    `/api/v1/projects/${purchasing}/cases/${caseId}`,
  );
  expect(started.evaluation.headline).not.toBeNull();
  // The engine's headline, exactly, in the one place the width shows it: the case's header, or on a
  // phone above the requirement it opens on.
  await expect(
    page
      .getByText(started.evaluation.headline as string, { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  // The requirement it opens on says what it asks, in its own region.
  const documents = started.evaluation.requirements.find((r) => r.id === "documents");
  const opened = page.getByRole("region", { name: documents?.name as string });
  await expect(opened.getByText(documents?.explanation as string, { exact: true })).toBeVisible();

  // The form is spent: Back returns to the list.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${list}(\\?|$)`));
  await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
});

test("New case across the projects lists what the reader may start, and opens a process's form", async ({
  page,
  person,
  signedIn,
}) => {
  const admin = await person("admin");
  const run = marker();
  const project = await projectWithTemplate(admin.ctx, `Catalog ${run}`);
  try {
    await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
    await signedIn("requester");
    // C from a page with no list of its own opens New case across the projects (CMP-8).
    await page.goto("/work");
    await expect(page.getByRole("heading", { level: 1, name: "My work" })).toBeAttached();
    await page.keyboard.press("c");
    await expect(page).toHaveURL("/new");
    await expect(page.getByRole("heading", { level: 1, name: "New case" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Purchasing" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: `Catalog ${run}` })).toBeVisible();
    expect(await axe(page)).toEqual([]);

    // Each process says what it is for, its description, under its name (CMP-8).
    await expect(
      page
        .locator("#main")
        .getByText(/^A purchase with its quote and justification/)
        .first(),
    ).toBeVisible();
    // A search, open on a phone too, keeps the project it names, kept in the address.
    await page.getByRole("searchbox", { name: "Search processes" }).fill(run);
    await expect(page).toHaveURL(new RegExp(`/new\\?q=${run}$`));
    await expect(page.getByRole("heading", { level: 2, name: "Purchasing" })).toHaveCount(0);
    await page
      .locator("#main")
      .getByRole("link", { name: /^Purchase request/ })
      .click();
    await expect(page).toHaveURL(
      `/projects/${project.slug}/cases/new?process=purchase-request&from=new`,
    );
    // The process's name goes back to the choice it came from.
    await expect(page.getByRole("textbox", { name: "Item" })).toBeVisible();
    await page
      .locator("#main")
      .getByRole("link", { name: "Purchase request", exact: true })
      .click();
    await expect(page).toHaveURL("/new");

    // The palette offers each process by name, in its project.
    const field = await openPalette(page);
    await field.fill(`Purchase request ${run}`);
    await page
      .getByRole("option", { name: new RegExp(`New Purchase request.*Catalog ${run}`) })
      .click();
    await expect(page).toHaveURL(`/projects/${project.slug}/cases/new?process=purchase-request`);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("the client hides the ways to start a case when whoami says the reader may not", async ({
  page,
  signedIn,
}) => {
  await signedIn("reviewer");
  // The seed grants every person a role that may; this reader's session says they hold only what
  // reads the project. The server's own refusal is proved in packages/service (start-case.test.ts).
  await page.route(/\/api\/v1\/whoami$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      permissions: { organization: string[]; projects: Record<string, string[]> };
    };
    body.permissions.organization = [];
    body.permissions.projects = Object.fromEntries(
      Object.keys(body.permissions.projects).map((id) => [id, ["project.read"]]),
    );
    await route.fulfill({ response, json: body });
  });
  await page.goto(list);
  await expect(page.getByRole("heading", { name: "Cases" })).toBeAttached();
  await expect(page.getByRole("link", { name: "New case" })).toHaveCount(0);

  await page.goto(`${list}/new`);
  await expect(page.getByText("You cannot start cases in Purchasing")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start case" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "New case" })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to cases" }).click();
  await expect(page).toHaveURL(new RegExp(`${list}(\\?|$)`));
});

test("an archived project offers no new case, in its list or at its address", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const name = `Archived ${marker()}`;
  const { id, slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await api(admin.ctx).post(`/api/v1/projects/${id}/archive`);
    await page.goto(`/projects/${slug}/cases`);
    await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
    await expect(page.locator("#main").getByRole("link", { name: "New case" })).toHaveCount(0);
    // The sidebar's New case goes across the projects instead, where the admin may start one.
    if (!phone(page))
      await expect(page.getByRole("link", { name: "New case", exact: true })).toHaveAttribute(
        "href",
        "/new",
      );

    await page.goto(`/projects/${slug}/cases/new`);
    await expect(page.getByText(`${name} is archived, so no case starts in it.`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start case" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to cases" })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test.describe("the intake form kept and the start's dry run", () => {
  test.use({ keepIntake: true });

  test("Start case says what starting does, a reload keeps what was typed, and the case opens on the file it needs", async ({
    page,
    signedIn,
  }) => {
    const requester = await signedIn("requester");
    const run = marker();
    const listed = page.waitForResponse(/\/api\/v1\/unsent-texts\?process_id=/);
    await page.goto(`${list}/new`);
    await expect(page.getByRole("textbox", { name: "Item" })).toBeFocused();
    const processId = new URL((await listed).url()).searchParams.get("process_id") as string;
    // What another run of this test left is cleared first.
    await api(requester.ctx).post("/api/v1/unsent-texts", {
      process_id: processId,
      place: "intake",
      body: "",
    });
    await page.reload();

    await page.getByRole("textbox", { name: "Item" }).fill(`Desks ${run}`);
    await page.getByRole("textbox", { name: "Amount" }).fill("1,250.00");
    await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
    await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
    // Hovering Start case asks what starting does: what it introduces and whom it asks.
    const startButton = page.getByRole("button", { name: "Start case" });
    await startButton.hover();
    await expect(startButton).toHaveAccessibleDescription(/introduces .*Waiting on you for /);

    // A reload opens the form with what was typed, kept on the server a second after typing.
    await expect
      .poll(
        async () =>
          (
            await api(requester.ctx).get<{ items: { body: string }[] }>(
              `/api/v1/unsent-texts?process_id=${processId}`,
            )
          ).items[0]?.body ?? "",
      )
      .toContain(`Chairs ${run}`);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveValue(`Northwind ${run}`);
    await expect(page.getByRole("textbox", { name: "Reason for the purchase" })).toHaveValue(
      `Chairs ${run}`,
    );

    await page.getByRole("button", { name: "Start case" }).click();
    await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/[0-9a-f-]{36}\?requirement=/);
    // The case opens on what it asks of the requester first, the file it needs.
    await expect(page.getByRole("button", { name: "Choose file" })).toBeFocused();
    // The start spent what was kept.
    const kept = await api(requester.ctx).get<{ items: unknown[] }>(
      `/api/v1/unsent-texts?process_id=${processId}`,
    );
    expect(kept.items).toEqual([]);
  });
});
