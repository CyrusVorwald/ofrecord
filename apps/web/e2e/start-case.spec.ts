import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, followSummary, openPalette, phone } from "./support/page.ts";
import { dropFiles } from "./support/presses.ts";
import { cleanUp, grantRole, projectId, projectWithTemplate } from "./support/projects.ts";
import type { SignedIn } from "./support/session.ts";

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
  await expect(page.getByRole("heading", { name: /^New (case|purchase request)$/ })).toBeVisible();
  // What is bought comes first and names the case (OWN-4).
  const item = page.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  await expectNoAxeViolations(page);

  // Sent empty, each field that needs a value says so, and the error summary, which takes focus,
  // links to each (IN-5, FM-1).
  await page.getByRole("button", { name: "Submit request" }).click();
  await expect(item).toHaveAccessibleDescription(/Item is required\.$/);
  await followSummary(page, "Item is required.", item);
  const amount = page.getByRole("textbox", { name: "Amount" });
  await expect(amount).toHaveAccessibleDescription("USD Amount is required.");
  await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveAccessibleDescription(
    "Vendor is required.",
  );
  await expect(
    page.getByRole("textbox", { name: "Reason for the purchase" }),
  ).toHaveAccessibleDescription(/Reason for the purchase is required\.$/);
  await expectNoAxeViolations(page);

  await item.fill(`Chairs ${run}`);
  await amount.fill("1,250.00");
  await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
  await page.getByRole("combobox", { name: "Category (optional)" }).selectOption("Equipment");
  await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
  // The quote, dropped on the form: the one type it asks for, applied by rule.
  await dropFiles(item, [
    {
      name: `quote-${run}.txt`,
      mimeType: "text/plain",
      text: `Northwind ${run} quote, 1,250.00 USD.`,
    },
  ]);
  await expect(page.getByRole("button", { name: `Quote Type of quote-${run}.txt` })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Submit request" }).click();

  // One command started it, bound the quote, and submitted it; the toast names whom it went to.
  await expect(page.getByText(/^Sent to .+ for Budget review\.$/).first()).toBeVisible({
    timeout: 30_000,
  });
  // Over the list, the dialog closes on the list, as Linear's create does, and its toast's View
  // case opens the case; on a phone, the page opens the case itself.
  if (!phone(page)) {
    await expect(page).toHaveURL(/\/projects\/purchasing\/cases(\?.*)?$/);
    await page.getByRole("button", { name: "View case" }).click();
  }
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/[0-9a-f-]{36}(\?.*)?$/);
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
  // What the requester was asked is done: submitted with the quote.
  const documents = started.evaluation.requirements.find((r) => r.id === "documents");
  expect(documents?.status).toBe("satisfied");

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
    await expectNoAxeViolations(page);

    // Each process says what it is for, its description, under its name (CMP-8).
    await expect(
      page
        .locator("#main")
        .getByText(/^A purchase with its quote/)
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

test("a Project renamed while New case is open shows its new name there", {
  tag: "@once",
}, async ({ page, signedIn }) => {
  const admin = await signedIn("admin");
  const run = marker();
  const name = `Catalog ${run}`;
  const { id, slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await page.goto("/new");
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
    // Renamed elsewhere: project.changed reaches the tab, with no navigation here (quality web-9b, 4).
    const renamed = `Renamed ${run}`;
    await api(admin.ctx).patch(`/api/v1/projects/${id}`, { name: renamed });
    await expect(page.getByRole("heading", { level: 2, name: renamed })).toBeVisible();
    await expect(page).toHaveURL("/new");
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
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
  await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
  await expect(page.getByRole("link", { name: "New case" })).toHaveCount(0);

  await page.goto(`${list}/new`);
  await expect(page.getByText("You cannot start cases in Purchasing")).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Start case|Submit request)$/ })).toHaveCount(0);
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
    await expect(page.getByRole("button", { name: /^(Start case|Submit request)$/ })).toHaveCount(
      0,
    );
    await expect(page.getByRole("link", { name: "Back to cases" })).toBeVisible();
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test.describe("the intake form kept and the start's dry run", () => {
  test.use({ keepIntake: true });

  // A project of the test's own: a kept draft is the requester's for one process, so the desktop
  // and phone runs, and core-loop's kept form, never write over each other's.
  test("Submit request says whom the case goes to, a reload keeps what was typed and the file, and the start spends the draft", async ({
    page,
    person,
    signedIn,
  }) => {
    const admin = await person("admin");
    const run = marker();
    const project = await projectWithTemplate(admin.ctx, `Kept ${run}`);
    try {
      await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
      await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
      await keptIntake(page, await signedIn("requester"), run, project.slug);
    } finally {
      await cleanUp(admin.ctx, undefined, project.slug);
    }
  });
});

/** The kept intake form's test, in the project `slug`, signed in on `page` as the requester. */
async function keptIntake(page: Page, requester: SignedIn, run: string, slug: string) {
  const listed = page.waitForResponse(/\/api\/v1\/unsent-texts\?process_id=/);
  await page.goto(`/projects/${slug}/cases/new`);
  await expect(page.getByRole("textbox", { name: "Item" })).toBeFocused();
  const processId = new URL((await listed).url()).searchParams.get("process_id") as string;

  await page.getByRole("textbox", { name: "Item" }).fill(`Desks ${run}`);
  await page.getByRole("textbox", { name: "Amount" }).fill("1,250.00");
  await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
  await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
  await dropFiles(page.getByRole("textbox", { name: "Item" }), [
    { name: `quote-${run}.txt`, mimeType: "text/plain", text: `Northwind ${run}, 1,250.00 USD.` },
  ]);
  const chip = page.getByRole("button", { name: `Quote Type of quote-${run}.txt` });
  await expect(chip).toBeVisible({ timeout: 30_000 });
  // Hovering Submit request asks what it does: whom the case goes to once the quote is in.
  const startButton = page.getByRole("button", { name: "Submit request" });
  await startButton.hover();
  await expect(startButton).toHaveAccessibleDescription(/Waiting on .+ for Budget review\./);

  /** The draft the server keeps for this form, as the next reload reads it. */
  const keptDraft = async () =>
    (
      await api(requester.ctx).get<{ items: { body: string; updated_at: string }[] }>(
        `/api/v1/unsent-texts?process_id=${processId}`,
      )
    ).items[0];
  /** Reloads, and the form opens with what was typed and the file. */
  const reloadsKept = async () => {
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveValue(`Northwind ${run}`);
    await expect(page.getByRole("textbox", { name: "Reason for the purchase" })).toHaveValue(
      `Chairs ${run}`,
    );
    await expect(chip).toBeVisible();
  };
  // A reload opens the form with what was typed, kept on the server a second after typing, and
  // the file kept with the draft, its chip shown again.
  await expect.poll(async () => (await keptDraft())?.body ?? "").toContain(`Chairs ${run}`);
  const keptAt = (await keptDraft())?.updated_at ?? "";
  await reloadsKept();
  // Bringing the file back keeps the draft again, with what was typed, so a second reload, after
  // the person changes nothing but a file, still has it (clarity critique, requester).
  await expect
    .poll(async () => (await keptDraft())?.updated_at ?? "", { timeout: 10_000 })
    .not.toBe(keptAt);
  await reloadsKept();

  await page.getByRole("button", { name: "Submit request" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/[0-9a-f-]{36}(\\?.*)?$`), {
    timeout: 30_000,
  });
  // The start spent what was kept.
  const kept = await api(requester.ctx).get<{ items: unknown[] }>(
    `/api/v1/unsent-texts?process_id=${processId}`,
  );
  expect(kept.items).toEqual([]);
}
