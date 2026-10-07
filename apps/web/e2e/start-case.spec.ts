import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { signedInPage } from "./support/session.ts";

// Starting a case from the purchase request's intake form, against the running app.

const list = "/projects/purchasing/cases";

test("a requester starts a case from the list's header and lands on it", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  const run = marker();
  await page.goto(list);
  await page.locator("header").getByRole("link", { name: "New case" }).click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/new$/);
  await expect(page.getByRole("heading", { name: "New case" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Amount" })).toBeFocused();
  expect(await axe(page)).toEqual([]);

  // Sent empty, the server names each field that needs a value; focus goes to the first.
  await page.getByRole("button", { name: "Start case" }).click();
  const amount = page.getByRole("textbox", { name: "Amount" });
  await expect(amount).toHaveAccessibleDescription("USD Amount is required.");
  await expect(amount).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Vendor" })).toHaveAccessibleDescription(
    "Vendor is required.",
  );
  await expect(
    page.getByRole("textbox", { name: "Reason for the purchase" }),
  ).toHaveAccessibleDescription("Reason for the purchase is required.");
  expect(await axe(page)).toEqual([]);

  await amount.fill("1,250.00");
  await page.getByRole("textbox", { name: "Vendor" }).fill(`Northwind ${run}`);
  await page.getByRole("combobox", { name: "Category (optional)" }).selectOption("Equipment");
  await page.getByRole("textbox", { name: "Reason for the purchase" }).fill(`Chairs ${run}`);
  await page.getByRole("button", { name: "Start case" }).click();

  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: `Northwind ${run}` })).toBeVisible();
  const caseId = page.url().split("/").pop() as string;
  const projects = await api(requester.ctx).get<{ items: { id: string; slug: string }[] }>(
    "/api/v1/projects?limit=200",
  );
  const purchasing = projects.items.find((p) => p.slug === "purchasing");
  const started = await api(requester.ctx).get<CaseDetail>(
    `/api/v1/projects/${purchasing?.id}/cases/${caseId}`,
  );
  expect(started.evaluation.headline).not.toBeNull();
  await expect(
    page.getByText(started.evaluation.headline as string, { exact: true }),
  ).toBeVisible();

  // The form is spent: Back returns to the list.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${list}(\\?|$)`));
  await expect(page.getByRole("heading", { name: "Cases" })).toBeAttached();
});

test("the client hides the ways to start a case when whoami says the reader may not", async ({
  page,
  playwright,
  baseURL,
}) => {
  await signedInPage({ playwright, page, baseURL: baseURL as string }, "reviewer");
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
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const name = `Archived ${marker()}`;
  const { id, slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await api(admin.ctx).post(`/api/v1/projects/${id}/archive`);
    await page.goto(`/projects/${slug}/cases`);
    await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
    await expect(page.getByRole("link", { name: "New case" })).toHaveCount(0);

    await page.goto(`/projects/${slug}/cases/new`);
    await expect(page.getByText(`${name} is archived, so no case starts in it.`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start case" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Back to cases" })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
