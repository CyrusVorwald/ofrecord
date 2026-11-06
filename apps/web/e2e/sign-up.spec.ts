import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";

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
  // axe runs as a script in the page, which the no-script project turns off; the others scan.
  const scanned = async () => {
    if (test.info().project.name !== "phone-no-js") await expectNoAxeViolations(page);
  };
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
  await scanned();

  // Every problem at once, beside its field, from the server.
  await page.getByLabel("Your name").fill("");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveTitle("Error: Create your organization");
  const summary = page.getByRole("alert");
  await expect(
    summary.getByRole("link", { name: "Enter a name for the organization." }),
  ).toBeVisible();
  await expect(summary.getByRole("link", { name: "Enter a name for yourself." })).toBeVisible();
  // The time zone deadlines count in, asked on the same form (owner, 22 October).
  await expect(
    summary.getByRole("link", { name: "Choose the time zone deadlines count in." }),
  ).toBeVisible();
  const organization = page.getByLabel("Organization name");
  await expect(organization).toHaveAttribute("aria-invalid", "true");
  // The first field with a problem takes focus, with no script.
  await expect(organization).toBeFocused();
  await scanned();

  await organization.fill(name);
  await page.getByLabel("Your name").fill("Rowan Reviewer");
  await page.getByLabel("Time zone").selectOption("America/Chicago");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL("/");
  // The app past sign-up runs in the browser; with no script, the sign-up itself is what is judged.
  if (test.info().project.name !== "phone-no-js")
    await expect(page.getByRole("heading", { level: 1, name: "Getting started" })).toBeVisible();
  const me = (await (await page.request.get("/api/v1/whoami")).json()) as {
    organization: { name: string; slug: string };
  };
  expect(me.organization).toEqual(expect.objectContaining({ name, slug: `signup-${run}` }));
  // Made with its working calendar: nothing to confirm.
  const settings = (await (await page.request.get("/api/v1/organization/settings")).json()) as {
    calendar: { time_zone: string; holidays: string };
  };
  expect(settings.calendar).toMatchObject({ time_zone: "America/Chicago", holidays: "us_federal" });
});
