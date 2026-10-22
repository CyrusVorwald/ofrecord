import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";

/**
 * Self-serve sign-up (wave 7, OWN-2): the identity provider's sign-in proves the address, then the
 * form makes the organization and signs its first administrator in, who lands on Getting started.
 * Each run adds an organization, `signup-<marker>`, to the database, as organization-setup's do.
 */
test("a person signs up, names the organization, and lands on Getting started as its administrator", async ({
  page,
}) => {
  const run = marker();
  const name = `Signup ${run}`;
  await page.goto("/auth/sign-up");
  // Keycloak's one screen: a sign-in, or in a realm that allows it, an account made there.
  await page.locator("#username").fill("reviewer@example.com");
  await page.locator("#password").fill("password");
  await page.locator("#kc-login").click();

  await expect(page).toHaveURL("/auth/sign-up");
  await expect(
    page.getByRole("heading", { level: 1, name: "Create your organization" }),
  ).toBeVisible();
  await expect(page.getByText("Signed in as reviewer@example.com.")).toBeVisible();
  // The provider's name for the person is offered as theirs.
  await expect(page.getByLabel("Your name")).toHaveValue(/Rowan/);
  expect(await axe(page)).toEqual([]);

  // Every problem at once, beside its field, from the server.
  await page.getByLabel("Your name").fill("");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("Enter a name for the organization.")).toBeVisible();
  await expect(page.getByText("Enter a name for yourself.")).toBeVisible();
  await expect(page.getByLabel("Organization name")).toHaveAttribute("aria-invalid", "true");
  expect(await axe(page)).toEqual([]);

  await page.getByLabel("Organization name").fill(name);
  await page.getByLabel("Your name").fill("Rowan Reviewer");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1, name: "Getting started" })).toBeVisible();
  const me = (await (await page.request.get("/api/v1/whoami")).json()) as {
    organization: { name: string; slug: string };
  };
  expect(me.organization).toEqual(expect.objectContaining({ name, slug: `signup-${run}` }));
});
